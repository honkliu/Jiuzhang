import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, TextField, Tooltip, useMediaQuery, useTheme } from '@mui/material';
import { ChevronLeft, ChevronRight, Brush as BrushIcon, BrokenImage as BrokenImageIcon, History as HistoryIcon, EditNote as EditNoteIcon } from '@mui/icons-material';
import { keyframes } from '@emotion/react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { UserAvatar } from '@/components/Shared/UserAvatar';
import { ImageHoverPreview } from '@/components/Shared/ImageHoverPreview';
import { MediaReferenceBadge } from '@/components/Shared/MediaReferenceBadge';
import { ImageLightbox, type LightboxGroup } from '@/components/Shared/ImageLightbox';
import { VoiceMessageBubble } from '@/components/Chat/VoiceMessageBubble';
import { MessageHistory } from '@/components/Chat/MessageHistory';
import { imageGenerationService } from '@/services/imageGeneration.service';
import { signalRService } from '@/services/signalr.service';
import type { Message } from '@/services/chat.service';
import { useLanguage } from '@/i18n/LanguageContext';

// Work around TS2590 ("union type too complex") from MUI Box typings in some TS versions.
const BoxAny = Box as any;

/** Recent messages a new scene is drawn from. */
const SCENE_DIALOGUE_SIZE = 10;
/** Older lines belong to an earlier conversation, so a new scene ignores them. */
const SCENE_DIALOGUE_WINDOW_MS = 3 * 60 * 1000;
/** A scene older than this is a new episode: the next one is planned from scratch, not continued. */
const SCENE_CONTINUITY_MS = 5 * 60 * 1000;
const MAX_LINES_PROMPT_CHARS = 300;
/** Text length in Chinese characters; a Latin letter, digit or space is half as wide, so it counts as half. */
const measureText = (text: string) =>
  Array.from(text).reduce((sum, char) => sum + (char.codePointAt(0)! >= 0x2e80 ? 1 : 0.5), 0);
/** Longer lines in an ellipse wrap into its corners and look clipped, so only short ones get one. */
const SHORT_BUBBLE_MAX_WIDTH = 16;
/** Up to here a bubble is a soft pillow; longer text gets a squarer box, which wastes less room. */
const MEDIUM_BUBBLE_MAX_WIDTH = 80;
type BubbleShape = 'ellipse' | 'pillow' | 'box' | 'drawn';
/** Few words are 1px larger and many words 1px smaller than the normal 16px, never more. */
const SMALL_BUBBLE_TEXT = '0.9375rem';
const bubbleTextSize = (width: number) => (width <= 6 ? '1.0625rem' : width <= 40 ? '1rem' : SMALL_BUBBLE_TEXT);
/** Points spread evenly around a rounded 100 x 100 shape, alternating between its edge and `depth` inside it. */
const jaggedPoints = (teeth: number, depth: number) => {
  const samples = Array.from({ length: 721 }, (_, i) => {
    const angle = (i / 720) * 2 * Math.PI;
    const bend = (value: number) => Math.sign(value) * Math.abs(value) ** (2 / 3.5);
    return [bend(Math.cos(angle)), bend(Math.sin(angle))];
  });
  // Bubbles are wider than tall, so horizontal distance counts for more when spacing the teeth.
  const lengths = [0];
  for (let i = 1; i < samples.length; i += 1) {
    lengths.push(lengths[i - 1] + Math.hypot((samples[i][0] - samples[i - 1][0]) * 2.4, samples[i][1] - samples[i - 1][1]));
  }
  return Array.from({ length: teeth * 2 }, (_, i) => {
    const target = ((i + 0.5) / (teeth * 2)) * lengths[720];
    const [x, y] = samples[lengths.findIndex((length) => length >= target)];
    const reach = i % 2 ? 50 * (1 - depth) : 50;
    return [50 + x * reach, 50 + y * reach];
  });
};
const pointText = (point: number[]) => point.map((value) => value.toFixed(1)).join(' ');
const spikyPath = (teeth: number, depth: number) => `M${jaggedPoints(teeth, depth).map(pointText).join('L')}Z`;
const wavyPath = (teeth: number, depth: number) => {
  const points = jaggedPoints(teeth, depth);
  const middle = (i: number) => {
    const next = points[(i + 1) % points.length];
    return pointText([(points[i][0] + next[0]) / 2, (points[i][1] + next[1]) / 2]);
  };
  return `M${middle(points.length - 1)}${points.map((point, i) => `Q${pointText(point)} ${middle(i)}`).join('')}Z`;
};
/** Slightly uneven outlines, as if drawn by hand. */
const BUBBLE_OUTLINES: Record<BubbleShape, string[]> = {
  ellipse: ['50%', '56% 44% 47% 53% / 54% 57% 43% 46%', '44% 56% 53% 47% / 57% 54% 46% 43%'],
  pillow: [
    '36px 28px 38px 30px / 30px 34px 28px 34px',
    '28px 38px 30px 36px / 34px 28px 34px 30px',
    '38px 32px 28px 36px / 28px 36px 32px 28px',
  ],
  box: ['14px 10px 16px 12px', '10px 16px 12px 14px', '22px'],
  // SVG paths: sharp spikes, small spikes and a wavy edge.
  drawn: [spikyPath(16, 0.17), spikyPath(14, 0.09), wavyPath(11, 0.12)],
};
const FONT_LINK_ID = 'kankan-lxgw-wenkai-font';
const FONT_CSS_URL = 'https://cdn.jsdelivr.net/npm/lxgw-wenkai-webfont@1.7.0/lxgwwenkai-regular.css';
const COMIC_FONT = "'LXGW WenKai', 'Kaiti SC', 'STKaiti', 'KaiTi', cursive";
/** Graphite tone and weight matched to the generated pencil portraits. */
const INK = '#34343a';
const INK_STROKE = 1.75;
const CONTROLS_RESERVE_PX = 64;
/** Room for a bubble's tail between the bubble and the edge of its cell. */
const TAIL_SPACE_PX = 30;
/** Portrait scale steps tried, largest first, before a long bubble is left to scroll. */
const PORTRAIT_FIT_STEPS = [1, 0.82, 0.68, 0.56];
const MIN_PORTRAIT_PX = 64;
const MIN_PAIR_PX = 140;
/** Widest a bubble beside the pair shot may grow when its text does not fit. */
const PAIR_WIDE_BUBBLE_PX = 640;
/** Recent lines of each person kept on screen; 1 shows just the new line and the last reply. */
const LINES_PER_SIDE = 1;
/** Space between stacked bubbles of one person. */
const STACK_GAP_PX = 8;
/** The generated drawings already fade to white paper; this only softens any leftover edge. */
const PORTRAIT_MASK =
  'linear-gradient(to right, transparent 0%, #000 12%, #000 88%, transparent 100%), ' +
  'linear-gradient(to bottom, transparent 0%, #000 10%, #000 86%, transparent 100%)';
/** Drawn portraits fade out at the edges, so they are shown larger than the plain avatar. */
const DRAWN_PORTRAIT_SCALE = 1.3;

const fadeIn = keyframes`
  from { opacity: 0; transform: translateY(6px) scale(0.98); }
  to { opacity: 1; transform: none; }
`;

const portraitFadeIn = keyframes`
  from { opacity: 0; }
  to { opacity: 1; }
`;

type Side = 'left' | 'right';

interface ComicTurn {
  side: Side;
  messages: Message[];
  /** Every other line of one person sits in the other spot, so their lines do not stay pinned in one place. */
  alt?: boolean;
}

interface ComicPanel {
  /** The message this panel introduces; the panel's id. */
  id: string;
  turns: ComicTurn[];
  /** Only the new message, so lookups ignore the carried line. */
  messageIds: string[];
}

export interface ComicParticipant {
  userId?: string;
  displayName?: string;
  avatarUrl?: string;
  gender?: string;
}

interface ChatRoom4DProps {
  chatId: string;
  messages: Message[];
  /** A: the other person, drawn top-left. */
  leftParticipant: ComicParticipant | null;
  /** B: the current user, drawn bottom-right. */
  rightParticipant: ComicParticipant | null;
  hasOlderMessages: boolean;
  onLoadOlderMessages: () => Promise<boolean>;
  /** True while the composer has text; reading history snaps back to the latest panel. */
  isComposing?: boolean;
  onGenerateFromText?: (selectedText: string) => Promise<void>;
  imageGroups?: LightboxGroup[];
  imageGroupIndexByUrl?: Record<string, number>;
  mediaReferenceNumberByMessageId?: Record<string, number>;
}

const getMediaUrl = (message: Message) => message.thumbnailUrl || message.mediaUrl || '';
const getFullImageUrl = (message: Message) => message.mediaUrl || message.thumbnailUrl || '';

/**
 * The chat background travels on every text message, the way the sender's avatar does: the text
 * message's unused fileName holds `kankan4d-bg:<json>`. Whoever draws a new scene stamps it on their
 * next message and the other person's view switches when that message arrives. Portraits are keyed
 * by user id because each viewer sees the other person on the left.
 */
const BACKGROUND_PREFIX = 'kankan4d-bg:';

export interface ChatBackground {
  /** When it was drawn (ms). The newest wins, so a reply still stamped with the old one cannot revert it. */
  at: number;
  /** One picture of both people. */
  pair?: string;
  /** Separate portraits by user id. */
  portraits?: Record<string, string>;
  /** How it was planned, so whoever draws the next one continues from it. */
  shot?: SceneShot;
  /** The user on the shot's left side (the other person, as the drawer saw it). */
  shotLeft?: string;
}

const parseBackgroundStamp = (fileName?: string): ChatBackground | null => {
  if (!fileName?.startsWith(BACKGROUND_PREFIX)) return null;
  try {
    const value = JSON.parse(fileName.slice(BACKGROUND_PREFIX.length));
    if (!value || typeof value.at !== 'number') return null;
    if (typeof value.pair === 'string' || (value.portraits && typeof value.portraits === 'object')) return value as ChatBackground;
  } catch {
    // Not a background stamp.
  }
  return null;
};

const backgroundOf = (message: Message) => (
  message.messageType === 'text' && !message.isDeleted ? parseBackgroundStamp(message.fileName) : null
);

const newerBackground = (a: ChatBackground | null, b: ChatBackground | null) => {
  if (!a) return b;
  if (!b) return a;
  return b.at > a.at ? b : a;
};

/** A scene drawn here that no sent message carries yet; `afterId` is the last message when it was drawn. */
interface PendingBackground {
  background: ChatBackground;
  afterId?: string;
}

const pendingBackgroundKey = (chatId: string) => `kankan.chat.4d.background:${chatId}`;

const readPendingBackground = (chatId: string): PendingBackground | null => {
  try {
    const raw = window.localStorage.getItem(pendingBackgroundKey(chatId));
    const value = raw ? JSON.parse(raw) : null;
    return value?.background && typeof value.background.at === 'number' ? value as PendingBackground : null;
  } catch {
    return null;
  }
};

const writePendingBackground = (chatId: string, pending: PendingBackground | null) => {
  try {
    if (pending) window.localStorage.setItem(pendingBackgroundKey(chatId), JSON.stringify(pending));
    else window.localStorage.removeItem(pendingBackgroundKey(chatId));
  } catch {
    // Storage unavailable; the scene still shows for this session.
  }
};

/** The `fileName` a new text message should carry: the newest background seen in the chat or drawn here. */
export const backgroundStampFor = (chatId: string, messages: Message[]): string | undefined => {
  let current = readPendingBackground(chatId)?.background ?? null;
  messages.forEach((message) => {
    current = newerBackground(current, backgroundOf(message));
  });
  return current ? `${BACKGROUND_PREFIX}${JSON.stringify(current)}` : undefined;
};

/**
 * A new scene is also pushed at once over the live draft channel (relayed, never stored), so the other
 * person sees it without waiting for a message; the stamp on the next message still carries it if they
 * were away. The receiver keeps it as its own pending background until a sent message carries it.
 */
const BACKGROUND_EVENT = 'kankan4d:background';

export const isBackgroundDraft = (text?: string) => Boolean(text?.startsWith(BACKGROUND_PREFIX));

export const receiveBackgroundDraft = (chatId: string, text: string) => {
  const background = parseBackgroundStamp(text);
  if (!background) return;
  const pending = readPendingBackground(chatId);
  if (pending && pending.background.at >= background.at) return;
  writePendingBackground(chatId, { background });
  window.dispatchEvent(new CustomEvent(BACKGROUND_EVENT, { detail: chatId }));
};

const announceBackground = (chatId: string, background: ChatBackground) => {
  signalRService
    .sendDraftChanged(chatId, `${BACKGROUND_PREFIX}${JSON.stringify(background)}`)
    .catch((error) => console.error('Failed to announce the new scene:', error));
};

/** The other person's live, unsent text: shown as the newest panel while they type. */
const isDraft = (message: Message) => message.id.startsWith('draft_');

/** A sent message swaps its temporary id for the server's; the request id stays, so it remains one bubble. */
const bubbleKey = ({ messages: [message] }: ComicTurn) => message.clientRequestId ?? message.id;

const isRenderable = (message: Message) => {
  if (message.isDeleted || message.messageType === 'system') return false;
  if (message.messageType === 'text') return Boolean(message.text?.trim());
  return Boolean(getMediaUrl(message));
};

const cleanText = (text?: string) => (text || '').replace(/\[\/?red\]/gi, '').trim();

/**
 * One message is one panel, so paging reads like a film. Each panel shows its new message plus the
 * latest LINES_PER_SIDE lines of each side still "in the air". With 1, A1 A2 B1 A3 gives
 * (A1) (A2) (A2,B1) (B1,A3): the last reply stays put while the new line arrives.
 */
const buildPanels = (messages: Message[], rightUserId?: string): ComicPanel[] => {
  const lineCount: Record<Side, number> = { left: 0, right: 0 };
  const turns: ComicTurn[] = messages
    .filter(isRenderable)
    .map((message): ComicTurn => {
      const side: Side = message.senderId === rightUserId ? 'right' : 'left';
      const alt = lineCount[side] % 2 === 1;
      lineCount[side] += 1;
      return { side, messages: [message], alt };
    });

  const recent: Record<Side, number[]> = { left: [], right: [] };
  return turns.map((turn, index) => {
    recent[turn.side] = [...recent[turn.side], index].slice(-LINES_PER_SIDE);
    const id = turn.messages[0].id;
    // Time order, so the panel's own (newest) message is always the last turn.
    const shown = [...recent.left, ...recent.right].sort((a, b) => a - b).map((i) => turns[i]);
    return { id, turns: shown, messageIds: [id] };
  });
};

/**
 * A small director turns each block of dialogue into a shot: one shared place and light (so the two
 * portraits read as the same moment) plus a pose, framing, prop and mood for each person. Every
 * generation draws a fresh pose and framing that differ from the previous shot, and the place carries
 * forward unless the dialogue names a new one, so paging through reads like a comic that moves on.
 * The image model does not reliably infer any of this from (often Chinese) chat text, but it follows
 * these explicit lines.
 */
type Setting = 'indoor' | 'outdoor';

const SCENE_LOCATIONS: Array<{ pattern: RegExp; location: string; setting: Setting }> = [
  { pattern: /雨|下雨|伞|\b(?:rain|umbrella)/gi, location: '一家温馨的咖啡馆，靠着一扇挂着雨滴的大窗户', setting: 'indoor' },
  { pattern: /咖啡|拿铁|奶茶|\b(?:cafe|coffee|latte|tea)/gi, location: '一家安静的小咖啡馆，有窗户和一张圆桌', setting: 'indoor' },
  { pattern: /做饭|厨房|菜|煮|炒|\b(?:cook|kitchen|recipe)/gi, location: '明亮的家庭厨房，有简单的置物架', setting: 'indoor' },
  { pattern: /吃饭|餐厅|饭店|火锅|晚餐|午饭|\b(?:dinner|lunch|restaurant)/gi, location: '一家朴素的街坊小饭馆', setting: 'indoor' },
  { pattern: /公园|散步|跑步|花|树|\b(?:park|walk|jog)/gi, location: '公园里一条安静的小路，旁边有几棵树', setting: 'outdoor' },
  { pattern: /海|沙滩|\b(?:beach|sea|ocean)/gi, location: '平静的海滩，远处是柔和的海平线', setting: 'outdoor' },
  { pattern: /学校|上课|老师|作业|考试|教室|\b(?:school|class|homework|exam|teacher)/gi, location: '阳光充足的学校教室', setting: 'indoor' },
  { pattern: /公司|上班|开会|老板|加班|同事|\b(?:office|meeting|work|boss)/gi, location: '明亮的现代办公室，靠着窗户', setting: 'indoor' },
  { pattern: /地铁|公交|车站|火车|机场|\b(?:subway|bus|train|station|airport)/gi, location: '安静的火车站站台', setting: 'outdoor' },
  { pattern: /商场|超市|买|逛街|\b(?:shop|store|mall|buy)/gi, location: '一条街坊小商店街', setting: 'outdoor' },
  { pattern: /书|图书馆|\b(?:library|book)/gi, location: '安静的图书馆，有高高的书架', setting: 'indoor' },
  { pattern: /借|盐|门|邻居|敲|\b(?:borrow|door|neighbor|knock)/gi, location: '一间小公寓的门口', setting: 'indoor' },
  { pattern: /晚安|睡|夜|星|月亮|\b(?:night|sleep|star|moon)/gi, location: '黄昏时安静的街道，路灯发出柔和的光', setting: 'outdoor' },
];
const DEFAULT_LOCATION = { location: '温馨明亮的日常公寓客厅，有一扇窗户', setting: 'indoor' as Setting };
/** Calm places a conversation can drift to when the dialogue names none. */
const WANDER_LOCATIONS: Array<{ location: string; setting: Setting }> = [
  DEFAULT_LOCATION,
  { location: '公园里一条安静的小路，旁边有几棵树', setting: 'outdoor' },
  { location: '一家安静的小咖啡馆，有窗户和一张圆桌', setting: 'indoor' },
  { location: '阳光充足的公寓阳台，摆着几盆绿植', setting: 'outdoor' },
  { location: '一条安静的林荫街道，两旁是低矮的房子', setting: 'outdoor' },
  { location: '河边的步道，有简单的栏杆', setting: 'outdoor' },
];

const POSES: Array<{ id: string; text: string; where?: Setting }> = [
  { id: 'gesture', text: '身体微微前倾，边说话边用一只手比划' },
  { id: 'chin', text: '一只手托着下巴，在认真听' },
  { id: 'arms', text: '双臂松松地抱在胸前，很放松' },
  { id: 'wave', text: '挥着一只手打招呼' },
  { id: 'head', text: '一只手挠着后脑勺' },
  { id: 'point', text: '用一根手指指向旁边' },
  { id: 'pockets', text: '双手插在口袋里，半侧着身', where: 'outdoor' },
  { id: 'lean', text: '靠在墙边或窗框上' },
  { id: 'sit', text: '坐在桌前，两只小臂搭在桌面上', where: 'indoor' },
  { id: 'phone', text: '一只手拿着手机，正从手机上抬起头' },
  { id: 'thumb', text: '竖起一个小小的大拇指' },
];

/** Framing ids; `FRAMING_TEXT` spells each one out so the model actually follows it. */
const FRAMINGS = ['chest-up', 'waist-up', 'three-quarter', 'full-body'];
const FRAMING_TEXT: Record<string, string> = {
  'chest-up': '胸部以上的近景',
  'waist-up': '腰部以上的中景',
  'three-quarter': '七分身，从头到膝盖',
  'full-body': '全身，从头到脚，能看到鞋子，周围的环境多露出一些',
};
const framingText = (framing: string) => FRAMING_TEXT[framing] ?? framing;

/** Two-person shots; the left person always stays left and the right person right, matching the bubbles. */
const STAGINGS: Array<{ id: string; text: string; where?: Setting }> = [
  { id: 'face', text: '两人面对面站着，保持舒适的距离，彼此转向对方，说话时带着自然的手势' },
  { id: 'sit-side', text: '两人并排坐在与场景相符的长椅、沙发或矮台阶上，半侧身朝向对方' },
  { id: 'walk', text: '两人并肩走着，左边的人领先半步，回头越过肩膀看着右边的人', where: 'outdoor' },
  { id: 'lean', text: '两人都背靠着矮栏杆、台面或墙，站得很近，半侧身朝向对方' },
  { id: 'table', text: '两人隔着一张小桌子相对而坐，彼此转向对方', where: 'indoor' },
  { id: 'point', text: '两人站得很近，左边的人指着某样东西，右边的人转头去看' },
  { id: 'selfie', text: '两人肩并肩站着，左边的人举起手机给两人自拍' },
];
/** Chance that a new take is two separate portraits instead of one picture of both people. */
const PORTRAITS_SHOT_CHANCE = 0.3;
/** Lower chance right after a portraits shot, so separate portraits rarely come twice in a row. */
const PORTRAITS_SHOT_REPEAT_CHANCE = 0.12;

const PROP_RULES: Array<{ pattern: RegExp; prop: string }> = [
  { pattern: /咖啡|拿铁|奶茶|\b(?:coffee|latte|tea)/i, prop: '一个纸咖啡杯' },
  { pattern: /雨|伞|\b(?:rain|umbrella)/i, prop: '一把收起的雨伞' },
  { pattern: /手机|照片|视频|截图|微信|\b(?:phone|photo|video)/i, prop: '手里拿着一部手机' },
  { pattern: /礼物|生日|\b(?:gift|present|birthday)/i, prop: '一个包装好的小礼物盒' },
  { pattern: /花|\b(?:flower)/i, prop: '几枝花' },
  { pattern: /书|作业|\b(?:book|homework)/i, prop: '一本书' },
  { pattern: /盐|借|\b(?:salt|borrow)/i, prop: '一小罐盐' },
  { pattern: /猫|\b(?:cat)/i, prop: '旁边有一只小猫' },
  { pattern: /狗|\b(?:dog|puppy)/i, prop: '旁边有一只小狗' },
  { pattern: /吃|饭|零食|饿|\b(?:eat|food|snack|hungry)/i, prop: '一小袋零食' },
  { pattern: /买|超市|商场|\b(?:shop|buy|mall)/i, prop: '一个纸质购物袋' },
  { pattern: /旅行|行李|出差|\b(?:travel|trip|luggage)/i, prop: '一个小行李箱' },
];
const AMBIENT_PROPS = [
  '单肩背着一个帆布袋',
  '一个纸杯',
  '旁边有一小盆绿植',
  '脖子上松松地围着一条围巾',
  '脖子上挂着一副耳机',
  '一个笔记本',
];

const MOOD_RULES: Array<{ pattern: RegExp; mood: string }> = [
  { pattern: /对不起|抱歉|不好意思|\b(?:sorry)/i, mood: '带着歉意，不好意思地笑着' },
  { pattern: /难过|累|哭|烦|唉|\b(?:sad|tired|upset)/i, mood: '有点疲惫和低落' },
  { pattern: /生气|讨厌|哼|\b(?:angry|annoyed)/i, mood: '俏皮地嘟着嘴，假装生气' },
  { pattern: /哈哈|笑|😂|😄|🤣|\b(?:haha|lol)/i, mood: '开心，正在笑' },
  { pattern: /谢谢|感谢|喜欢|爱|想你|❤|\b(?:thanks|love|miss you)/i, mood: '温暖又有点害羞，浅浅地微笑' },
  { pattern: /真的吗|什么？|啊？|天哪|！！|\b(?:really|wow)/i, mood: '惊讶，扬起眉毛' },
];

interface PortraitShot {
  pose: string;
  framing: string;
}

interface SceneShot {
  /** Missing in shots stored before pair shots existed, which were always portraits. */
  kind?: 'portraits' | 'pair';
  location: string;
  setting: Setting;
  left: PortraitShot;
  right: PortraitShot;
  /** Pair shots only. */
  staging?: string;
  framing?: string;
}

/** The full prompts for one shot: a pair shot has one picture, a portraits shot one per side. */
type ScenePrompts = { pair: string } | { left: string; right: string };

interface ScenePlan {
  chatId: string;
  shot: SceneShot;
  prompts: ScenePrompts;
}

/** A background as this viewer sees it: the other person on the left. */
interface ScenePortraits {
  left?: string;
  right?: string;
  pair?: string;
  at: number;
}

const sceneFor = (background: ChatBackground | null, leftUserId?: string, rightUserId?: string): ScenePortraits | undefined => {
  if (!background) return undefined;
  if (background.pair) return { pair: background.pair, at: background.at };
  const left = leftUserId ? background.portraits?.[leftUserId] : undefined;
  const right = rightUserId ? background.portraits?.[rightUserId] : undefined;
  return left && right ? { left, right, at: background.at } : undefined;
};

/** Places stored on shots drawn before the prompts were written in Chinese. */
const LEGACY_LOCATIONS: Record<string, string> = {
  'a cozy cafe by a large rainy window': '一家温馨的咖啡馆，靠着一扇挂着雨滴的大窗户',
  'a small quiet cafe with a window and a round table': '一家安静的小咖啡馆，有窗户和一张圆桌',
  'a bright home kitchen with simple shelves': '明亮的家庭厨房，有简单的置物架',
  'a simple neighborhood restaurant': '一家朴素的街坊小饭馆',
  'a quiet park path with a few trees': '公园里一条安静的小路，旁边有几棵树',
  'a calm beach with a soft horizon line': '平静的海滩，远处是柔和的海平线',
  'a sunny school classroom': '阳光充足的学校教室',
  'a bright modern office by a window': '明亮的现代办公室，靠着窗户',
  'a quiet train station platform': '安静的火车站站台',
  'a small neighborhood shop street': '一条街坊小商店街',
  'a calm library with tall bookshelves': '安静的图书馆，有高高的书架',
  'the doorway of a small apartment': '一间小公寓的门口',
  'a quiet street at dusk under soft streetlights': '黄昏时安静的街道，路灯发出柔和的光',
  'a cozy, bright everyday apartment living room with a window': '温馨明亮的日常公寓客厅，有一扇窗户',
  'a sunny apartment balcony with a few potted plants': '阳光充足的公寓阳台，摆着几盆绿植',
  'a quiet tree-lined street with low houses': '一条安静的林荫街道，两旁是低矮的房子',
  'a riverside walkway with a simple railing': '河边的步道，有简单的栏杆',
};

/** The background's shot as this viewer sees it (the drawer's left may be our right). */
const shotOf = (background: ChatBackground, leftUserId: string, chatId: string): SceneShot | undefined => {
  const stored = background.shot ?? readJson<SceneShot>(shotsStorageKey(chatId))[String(background.at)];
  if (!stored?.left || !stored?.right) return undefined;
  const shot = { ...stored, location: LEGACY_LOCATIONS[stored.location] ?? stored.location };
  const swapped = Boolean(background.shot && background.shotLeft && background.shotLeft !== leftUserId);
  return swapped ? { ...shot, left: shot.right, right: shot.left } : shot;
};

const pickRandom = <T,>(items: T[]): T => items[Math.floor(Math.random() * items.length)];

const sideLines = (panels: ComicPanel[], side: Side) => {
  let text = panels
    // The last turn is the panel's own message; the one before it is carried from an earlier panel.
    .map((panel) => panel.turns[panel.turns.length - 1])
    .filter((turn) => turn.side === side)
    .flatMap((turn) => turn.messages)
    .filter((message) => message.messageType === 'text')
    .map((message) => cleanText(message.text).replace(/\s+/g, ' '))
    // Commands to bots (e.g. "/p @someone ...") are not part of the conversation.
    .filter((line) => line && !line.startsWith('/'))
    .join(' / ')
    .replace(/[.。\s]+$/, '');
  if (text.length > MAX_LINES_PROMPT_CHARS) text = `${text.slice(0, MAX_LINES_PROMPT_CHARS)}…`;
  return text;
};

const matchLocation = (dialogue: string) => {
  let best: { location: string; setting: Setting } | null = null;
  let bestHits = 0;
  for (const rule of SCENE_LOCATIONS) {
    const hits = dialogue.match(rule.pattern)?.length ?? 0;
    if (hits > bestHits) {
      best = rule;
      bestHits = hits;
    }
  }
  return best;
};

/**
 * Plans the next shot. `previous` is the nearest earlier generated shot (story continuity);
 * `current` is this block's existing shot when the user asks for another take.
 */
const directShot = (dialogue: string, previous?: SceneShot, current?: SceneShot): SceneShot => {
  const named = matchLocation(dialogue);
  let place: { location: string; setting: Setting };
  if (named) {
    place = named;
  } else if (current) {
    place = Math.random() < 0.5
      ? pickRandom(WANDER_LOCATIONS.filter((item) => item.location !== current.location))
      : current;
  } else if (previous) {
    place = Math.random() < 0.65
      ? previous
      : pickRandom(WANDER_LOCATIONS.filter((item) => item.location !== previous.location));
  } else {
    place = DEFAULT_LOCATION;
  }

  const planSide = (side: Side, otherPose?: string): PortraitShot => {
    const avoidPose = new Set([previous?.[side].pose, current?.[side].pose, otherPose]);
    const poses = POSES.filter((item) => (!item.where || item.where === place.setting) && !avoidPose.has(item.id));
    const avoidFraming = new Set([previous?.[side].framing, current?.[side].framing]);
    const framings = FRAMINGS.filter((item) => !avoidFraming.has(item));
    return {
      pose: pickRandom(poses.length ? poses : POSES).id,
      framing: pickRandom(framings.length ? framings : FRAMINGS),
    };
  };
  const left = planSide('left');
  const right = planSide('right', left.pose);
  const lastWasPortraits = [previous, current].some((shot) => shot && shot.kind !== 'pair');
  if (Math.random() < (lastWasPortraits ? PORTRAITS_SHOT_REPEAT_CHANCE : PORTRAITS_SHOT_CHANCE)) {
    return { kind: 'portraits', location: place.location, setting: place.setting, left, right };
  }
  const avoidStaging = new Set([previous?.staging, current?.staging]);
  const stagings = STAGINGS.filter((item) => (!item.where || item.where === place.setting) && !avoidStaging.has(item.id));
  const avoidFraming = new Set([previous?.framing, current?.framing]);
  const framings = FRAMINGS.filter((item) => !avoidFraming.has(item));
  return {
    kind: 'pair',
    location: place.location,
    setting: place.setting,
    left,
    right,
    staging: pickRandom(stagings.length ? stagings : STAGINGS).id,
    framing: pickRandom(framings.length ? framings : FRAMINGS),
  };
};

const lightForHour = (hour: number) => {
  if (hour >= 5 && hour < 10) return '柔和的清晨光线';
  if (hour >= 10 && hour < 16) return '平和均匀的日光';
  if (hour >= 16 && hour < 19) return '温暖的午后斜阳，画面依然明亮通透';
  return '柔和的傍晚灯光，纸面依然明亮通透，不要暗沉';
};
const DEFAULT_LIGHT = '平和均匀的日光';
const DEFAULT_MOOD = '轻松友好';

const buildPortraitPrompt = (panels: ComicPanel[], shot: SceneShot, side: Side) => {
  const lines = sideLines(panels, side);
  const allLines = `${sideLines(panels, 'left')} ${sideLines(panels, 'right')}`;
  const portrait = shot[side];
  const pose = POSES.find((item) => item.id === portrait.pose) ?? POSES[0];
  const prop = PROP_RULES.find((rule) => rule.pattern.test(lines))?.prop
    ?? PROP_RULES.find((rule) => rule.pattern.test(allLines))?.prop
    ?? (Math.random() < 0.5 ? pickRandom(AMBIENT_PROPS) : null);
  const mood = MOOD_RULES.find((rule) => rule.pattern.test(lines))?.mood ?? DEFAULT_MOOD;
  const lastMessage = panels[panels.length - 1]?.turns.slice(-1)[0]?.messages.slice(-1)[0];
  const hour = new Date(lastMessage ? lastMessage.timestamp : Date.now()).getHours();
  const light = Number.isFinite(hour) ? lightForHour(hour) : DEFAULT_LIGHT;
  const facing = side === 'left' ? '右' : '左';

  // The pose/prop lines steer the picture; the vignette dissolves into white paper, so it sits on the
  // page without a frame.
  return [
    '画一格安静日常系漫画中的手绘画面，画面里只有参考图中的这个人，',
    `${framingText(portrait.framing)}，身体微微转向${facing}边，目光看向${facing}边，`,
    '像是在和画面外的某个人聊天。',
    `场景：${shot.location}，背景只是淡淡地勾勒几笔。`,
    `姿势：${pose.text}。`,
    prop ? `道具：${prop}。` : '',
    `情绪：${mood}。`,
    `光线：${light}。`,
    // The lines only steer mood and props above; quoting them makes the model letter them into the picture.
    '画风：清晰的深色铅笔轮廓线，精细的石墨线稿，头发和衣服上有可见的铅笔颗粒和轻微的交叉排线质感，',
    '柔和的彩色铅笔淡彩，低饱和度，以白色、浅灰、浅米色和褪色的蓝色为主，有通透的白纸感，',
    '没有强烈的阴影，不要光泽感、厚涂或3D渲染，不要照片写实。',
    '构图：人物位于画面中央，占据画面的大部分；背景是柔和的晕影，',
    '向四边逐渐消散成空白的白纸，没有画框、没有边框、没有分格线。',
    '保留这个人的脸型、发型、发色和标志性配饰，让人一眼认得出，画成干净的漫画角色。',
    '不要文字、不要字母、不要对话气泡、不要说明文字、不要水印。',
  ].filter(Boolean).join('');
};

const PAIR_PROP_RULES: Array<{ pattern: RegExp; prop: string }> = [
  { pattern: /咖啡|拿铁|奶茶|\b(?:coffee|latte|tea)/i, prop: '两人各拿着一个纸咖啡杯' },
  { pattern: /手机|照片|视频|截图|微信|\b(?:phone|photo|video)/i, prop: '其中一人在给另一个人看手机上的东西' },
];

const buildPairPrompt = (panels: ComicPanel[], shot: SceneShot, previous?: SceneShot) => {
  const leftLines = sideLines(panels, 'left');
  const rightLines = sideLines(panels, 'right');
  const dialogue = `${leftLines} ${rightLines}`;
  const staging = STAGINGS.find((item) => item.id === shot.staging) ?? STAGINGS[0];
  const single = PROP_RULES.find((rule) => rule.pattern.test(dialogue))?.prop
    ?? (Math.random() < 0.5 ? pickRandom(AMBIENT_PROPS) : null);
  const prop = PAIR_PROP_RULES.find((rule) => rule.pattern.test(dialogue))?.prop
    ?? (single ? `其中一人：${single}` : null);
  const mood = MOOD_RULES.find((rule) => rule.pattern.test(dialogue))?.mood ?? DEFAULT_MOOD;
  const lastMessage = panels[panels.length - 1]?.turns.slice(-1)[0]?.messages.slice(-1)[0];
  const hour = new Date(lastMessage ? lastMessage.timestamp : Date.now()).getHours();
  const light = Number.isFinite(hour) ? lightForHour(hour) : DEFAULT_LIGHT;
  const continuity = !previous
    ? ''
    : previous.location === shot.location
      ? '这是同一个地方稍后的时刻，两人已经走动过，换了位置。'
      : '这是同一天稍后的时刻，两人已经来到了这个新地方。';

  // Both avatars: faces kept, left/right kept, and the same white-paper vignette as the portraits so
  // the picture sits on the page without a frame.
  return [
    '画一格安静日常系漫画中的手绘画面，第一张参考图中的人在左边，',
    '第二张参考图中的人在右边，两人同在一个画面里，正在彼此交谈，',
    `${framingText(shot.framing ?? 'waist-up')}。`,
    `场景：${shot.location}，背景只是淡淡地勾勒几笔。`,
    `站位：${staging.text}。`,
    prop ? `道具：${prop}。` : '',
    `情绪：${mood}。`,
    `光线：${light}。`,
    continuity,
    // The lines only steer mood and props above; quoting them makes the model letter them into the picture.
    '画风：清晰的深色铅笔轮廓线，精细的石墨线稿，头发和衣服上有可见的铅笔颗粒和轻微的交叉排线质感，',
    '柔和的彩色铅笔淡彩，低饱和度，以白色、浅灰、浅米色和褪色的蓝色为主，有通透的白纸感，',
    '没有强烈的阴影，不要光泽感、厚涂或3D渲染，不要照片写实。',
    '构图：两人一起位于画面中央，占据画面的大部分；背景是柔和的晕影，',
    '向四边逐渐消散成空白的白纸，没有画框、没有边框、没有分格线。',
    '保留每个人的脸型、发型、发色和标志性配饰，让人一眼认得出，画成干净的漫画角色。',
    '左边的人始终在画面左侧，右边的人始终在画面右侧。',
    '不要文字、不要字母、不要对话气泡、不要说明文字、不要水印。',
  ].filter(Boolean).join('');
};

const shotsStorageKey = (chatId: string) => `kankan.chat.4d.shots:${chatId}`;

const readJson = <T,>(key: string): Record<string, T> => {
  try {
    const raw = window.localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
};

const ensureComicFont = () => {
  if (typeof document === 'undefined' || document.getElementById(FONT_LINK_ID)) return;
  const link = document.createElement('link');
  link.id = FONT_LINK_ID;
  link.rel = 'stylesheet';
  link.href = FONT_CSS_URL;
  document.head.appendChild(link);
};

/**
 * Tail pointing at the speaker, on the speaker's side of the bubble. In the portrait layout B's bubble
 * sits above B (tail down) and A's sits below A (tail up); in a pair shot it depends on the row.
 */
const BubbleTail: React.FC<{ side: Side; direction: 'up' | 'down'; compact: boolean; overlap: number }> = ({ side, direction, compact, overlap }) => {
  const up = direction === 'up';
  const edge = side === 'left' ? 'left' : 'right';
  return (
    <BoxAny
      component="svg"
      viewBox="0 0 30 34"
      sx={{
        position: 'absolute',
        [up ? 'bottom' : 'top']: `calc(100% - ${overlap}px)`,
        // Kept clear of the rounded corner, where the outline curves away from the tail.
        [edge]: compact ? '30%' : 'max(20%, 32px)',
        width: 22,
        height: 26,
        zIndex: 1,
        overflow: 'visible',
        transform: `scale(${side === 'right' ? -1 : 1}, ${up ? -1 : 1})`,
        pointerEvents: 'none',
      }}
    >
      {/* Open path: the fill hides the bubble border at the joint while the joint edge stays unstroked. */}
      <path
        d="M9 0 C 11 14, 7 24, 0 34 C 13 28, 21 17, 27 0"
        fill="#fff"
        stroke={INK}
        strokeWidth={INK_STROKE}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </BoxAny>
  );
};

/** `roll` is a random number from 0 up to 1; the words never affect the pick. */
const pickOutline = (shapes: BubbleShape[], roll: number) => {
  const options = shapes.flatMap((shape) => BUBBLE_OUTLINES[shape].map((outline) => ({ shape, outline })));
  return options[Math.floor(roll * options.length)];
};

/** A comic outline stretched over the whole bubble; the line keeps its thickness. */
const DrawnOutline: React.FC<{ path: string; zIndex?: number } & React.SVGProps<SVGPathElement>> = ({ path, zIndex = 0, ...pathProps }) => (
  <svg
    viewBox="0 0 100 100"
    preserveAspectRatio="none"
    aria-hidden
    style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none', zIndex }}
  >
    <path d={path} fill="none" strokeLinejoin="round" vectorEffect="non-scaling-stroke" {...pathProps} />
  </svg>
);

/** Consecutive images in a turn sit in one row instead of stacking. */
const groupMediaRuns = (messages: Message[]) => {
  const groups: Array<Message | Message[]> = [];
  for (const message of messages) {
    const last = groups[groups.length - 1];
    if (message.messageType === 'image') {
      if (Array.isArray(last)) last.push(message);
      else groups.push([message]);
    } else {
      groups.push(message);
    }
  }
  return groups;
};

interface SpeechBubbleProps {
  turn: ComicTurn;
  isMobile: boolean;
  mediaMaxPx: number;
  imageGroups?: LightboxGroup[];
  mediaReferenceNumberByMessageId?: Record<string, number>;
  /** Opens the image editor on this image of the chat's gallery. */
  onEditImage: (groupIndex: number) => void;
  /** Reports whether the content is taller than the room the bubble was given. */
  onOverflowChange?: (overflowing: boolean) => void;
  /** Defaults to the portrait layout: A's bubble points up at A, B's points down at B. */
  tail?: 'up' | 'down' | 'none';
  /** Which edge the tail sits on and leans toward; defaults to the speaker's side. */
  tailSide?: Side;
  /** How far a widened bubble may reach past the outer edge of its cell. */
  wideOutset?: number;
  /** Off for a line carried over from the previous panel, so only the new message appears. */
  animate?: boolean;
}

/** Image whose file is gone (expired upload): a small sketched placeholder instead of a broken icon. */
const MissingImage: React.FC = () => (
  <BoxAny
    sx={{
      width: 72,
      height: 56,
      borderRadius: '10px',
      border: `1.5px dashed ${INK}`,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      color: 'rgba(52, 52, 58, 0.6)',
    }}
  >
    <BrokenImageIcon fontSize="small" />
  </BoxAny>
);

const SpeechBubble: React.FC<SpeechBubbleProps> = ({ turn, isMobile, mediaMaxPx, imageGroups, mediaReferenceNumberByMessageId, onEditImage, onOverflowChange, tail, tailSide, wideOutset = 0, animate }) => {
  const { t } = useLanguage();
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  const hasMedia = turn.messages.some((message) => message.messageType !== 'text');
  const drafting = turn.messages.some(isDraft);
  const textWidth = turn.messages.reduce((sum, message) => sum + measureText(cleanText(message.text)), 0);
  const short = !hasMedia && textWidth <= SHORT_BUBBLE_MAX_WIDTH && turn.messages.length === 1;
  // Rolled each time the bubble appears, then held so it does not change shape while on screen.
  const [shapeRoll] = useState(Math.random);
  const { shape, outline } = pickOutline(
    short ? ['ellipse', 'pillow', 'box', 'drawn'] : !hasMedia && textWidth <= MEDIUM_BUBBLE_MAX_WIDTH ? ['pillow'] : ['box'],
    shapeRoll,
  );
  const drawn = shape === 'drawn';
  const compact = shape === 'ellipse';
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [moreBelow, setMoreBelow] = useState(false);
  // Text that does not fit its cell widens the bubble; the font size depends only on the text length.
  const [wide, setWide] = useState(false);

  // A wrapped paragraph keeps its box as wide as the space it was given, leaving a blank strip on the
  // right; size the text to its widest line instead so the bubble hugs the words.
  const hugText = useCallback(() => {
    const content = contentRef.current;
    if (!content || hasMedia) return;
    content.style.width = '';
    const range = document.createRange();
    range.selectNodeContents(content);
    const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0);
    range.detach();
    if (rects.length === 0) return;
    // Measured from the box's left edge so list numbers, which are not part of the text, keep their room.
    const left = short ? Math.min(...rects.map((rect) => rect.left)) : content.getBoundingClientRect().left;
    const widest = Math.ceil(Math.max(...rects.map((rect) => rect.right)) - left) + 1;
    if (widest < content.clientWidth - 1) content.style.width = `${widest}px`;
  }, [short, hasMedia]);

  // Text that still does not fit the wide bubble stays scrollable (no visible bar); a fading last line shows there is more.
  const updateMoreBelow = useCallback(() => {
    const node = scrollRef.current;
    if (!node) return;
    const overflowing = node.scrollHeight > node.clientHeight + 1;
    if (overflowing && !wide) {
      setWide(true);
      return;
    }
    setMoreBelow(node.scrollTop + node.clientHeight < node.scrollHeight - 2);
    onOverflowChange?.(overflowing);
  }, [wide, onOverflowChange]);

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (!scroller || !content) return;
    const update = () => {
      hugText();
      updateMoreBelow();
    };
    const onWindowResize = () => setWide(false);
    const observer = new ResizeObserver(update);
    observer.observe(scroller);
    observer.observe(content);
    window.addEventListener('resize', onWindowResize);
    update();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', onWindowResize);
    };
  }, [hugText, updateMoreBelow]);

  return (
    <BoxAny
      sx={{
        position: 'relative',
        pointerEvents: 'auto',
        isolation: 'isolate',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        flex: '0 1 auto',
        minHeight: 0,
        maxHeight: '100%',
        maxWidth: wide ? `calc(100% + ${wideOutset}px)` : isMobile ? '90%' : 'min(100%, 420px)',
        [turn.side === 'left' ? 'ml' : 'mr']: wide ? `-${wideOutset}px` : 0,
        minWidth: compact ? 72 : 96,
        color: '#1f1f1f',
        borderRadius: drawn ? 0 : outline,
        px: drawn ? 4 : compact ? (isMobile ? 2 : 2.5) : (isMobile ? 1.25 : 1.6),
        py: drawn ? 2.25 : compact ? (isMobile ? 1.1 : 1.35) : (isMobile ? 0.75 : 0.9),
        '&::before': {
          content: drawn ? 'none' : '""',
          position: 'absolute',
          inset: 0,
          zIndex: 0,
          borderRadius: 'inherit',
          bgcolor: '#fff',
          border: `${INK_STROKE}px ${drafting ? 'dashed' : 'solid'} ${INK}`,
        },
        opacity: drafting ? 0.85 : 1,
        fontFamily: COMIC_FONT,
        fontSize: bubbleTextSize(textWidth),
        lineHeight: 1.5,
        letterSpacing: '0.03em',
        animation: animate === false ? 'none' : `${fadeIn} 0.28s ease-out`,
      }}
    >
      {drawn ? (
        // Twice the line width: the white shape drawn over the tail below covers the inner half.
        <DrawnOutline path={outline} stroke={INK} strokeWidth={INK_STROKE * 2} strokeDasharray={drafting ? '6 5' : undefined} />
      ) : null}
      <BoxAny
        ref={scrollRef}
        data-comic-bubble=""
        onScroll={updateMoreBelow}
        sx={{
          position: 'relative',
          zIndex: 2,
          minHeight: 0,
          overflowY: 'auto',
          overflowX: 'hidden',
          overscrollBehavior: 'contain',
          ...(moreBelow
            ? {
                WebkitMaskImage: 'linear-gradient(to bottom, #000 calc(100% - 28px), transparent)',
                maskImage: 'linear-gradient(to bottom, #000 calc(100% - 28px), transparent)',
              }
            : {}),
          scrollbarWidth: 'none',
          '&::-webkit-scrollbar': { display: 'none' },
        }}
      >
        <BoxAny
          ref={contentRef}
          sx={{
            display: 'flex',
            flexDirection: 'column',
            gap: 0.75,
            alignItems: short ? 'center' : 'stretch',
            textAlign: short ? 'center' : 'left',
            wordBreak: 'break-word',
          }}
        >
          {groupMediaRuns(turn.messages).map((group) => {
            if (Array.isArray(group)) {
              return (
                <BoxAny
                  key={group[0].id}
                  sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, justifyContent: turn.side === 'left' ? 'flex-start' : 'flex-end' }}
                >
                  {group.map((imageMessage) => {
                    if (failedImages[imageMessage.id]) return <MissingImage key={imageMessage.id} />;
                    const groupIndex = imageGroups?.findIndex((item) => item.messageId === imageMessage.id) ?? -1;
                    return (
                      <BoxAny key={imageMessage.id} sx={{ position: 'relative', maxWidth: '100%' }}>
                      <ImageHoverPreview
                        src={getFullImageUrl(imageMessage)}
                        alt={t('chat.message.image')}
                        openOnHover
                        openOnClick
                        openOnTap
                        openOnLongPress={false}
                        onPreviewAction={imageGroups?.[groupIndex]?.canEdit ? () => onEditImage(groupIndex) : undefined}
                        previewActionLabel={t('image.editAction')}
                      >
                        {(previewProps) => (
                          <BoxAny
                            {...previewProps}
                            component="img"
                            src={getMediaUrl(imageMessage)}
                            alt={t('chat.message.image')}
                            onContextMenu={(event: React.MouseEvent<HTMLElement>) => {
                              event.preventDefault();
                            }}
                            onError={() => setFailedImages((prev) => ({ ...prev, [imageMessage.id]: true }))}
                            sx={{
                              display: 'block',
                              maxWidth: '100%',
                              maxHeight: mediaMaxPx,
                              borderRadius: '10px',
                              border: `1.5px solid ${INK}`,
                              cursor: 'zoom-in',
                              WebkitTouchCallout: 'none',
                            }}
                          />
                        )}
                      </ImageHoverPreview>
                      <MediaReferenceBadge number={mediaReferenceNumberByMessageId?.[imageMessage.id]} />
                      </BoxAny>
                    );
                  })}
                </BoxAny>
              );
            }

            const message = group;
            if (message.messageType === 'text') {
              return (
                <BoxAny
                  key={message.id}
                  sx={{
                    whiteSpace: 'pre-wrap',
                    '& p': { m: 0 },
                    '& p + p': { mt: 0.5 },
                    // Markers inside the text box: "120. ..." parses as a list, and an outside marker gets clipped by the bubble.
                    '& ul, & ol': { m: 0, pl: 0, listStylePosition: 'inside' },
                    '& li > p': { display: 'inline' },
                    '& h1, & h2, & h3, & h4, & h5, & h6': { m: 0, fontSize: 'inherit' },
                    '& pre, & code': { fontFamily: 'monospace', fontSize: SMALL_BUBBLE_TEXT, whiteSpace: 'pre-wrap' },
                    '& a': { color: 'inherit' },
                  }}
                >
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{cleanText(message.text)}</ReactMarkdown>
                </BoxAny>
              );
            }

            const url = getMediaUrl(message);
            if (message.messageType === 'voice') {
              return (
                <BoxAny key={message.id} sx={{ alignSelf: turn.side === 'left' ? 'flex-start' : 'flex-end' }}>
                  <VoiceMessageBubble url={message.mediaUrl || url} duration={message.duration} align={turn.side} isMobile={isMobile} />
                </BoxAny>
              );
            }

            if (message.messageType === 'video') {
              return (
                <BoxAny
                  key={message.id}
                  component="video"
                  src={message.mediaUrl || url}
                  controls
                  sx={{ maxWidth: '100%', maxHeight: Math.round(mediaMaxPx * 1.25), borderRadius: '10px', border: `1.5px solid ${INK}` }}
                />
              );
            }

            return (
              <BoxAny
                key={message.id}
                component="a"
                href={message.mediaUrl || url}
                target="_blank"
                rel="noreferrer"
                sx={{ color: 'inherit', fontSize: SMALL_BUBBLE_TEXT, wordBreak: 'break-all' }}
              >
                📎 {message.fileName || 'file'}
              </BoxAny>
            );
          })}
        </BoxAny>
      </BoxAny>
      {tail === 'none' ? null : (
        <BubbleTail side={tailSide ?? turn.side} direction={tail ?? (turn.side === 'left' ? 'up' : 'down')} compact={compact} overlap={drawn ? 10 : compact ? 7 : 2} />
      )}
      {drawn ? <DrawnOutline path={outline} zIndex={1} fill="#fff" /> : null}
    </BoxAny>
  );
};

interface PortraitProps {
  side: Side;
  align: 'flex-start' | 'flex-end';
  participant: ComicParticipant | null;
  url?: string;
  size: number;
  generating: boolean;
  onOpen: () => void;
}

const Portrait: React.FC<PortraitProps> = ({ side, align, participant, url, size, generating, onOpen }) => (
  <BoxAny
    data-comic-portrait={side}
    sx={{
      position: 'relative',
      flex: '0 0 auto',
      alignSelf: align,
      width: size,
      height: size,
      transition: 'width 0.25s ease, height 0.25s ease',
    }}
  >
    {url ? (
      <BoxAny
        key={url}
        component="img"
        src={url}
        alt=""
        draggable={false}
        onClick={onOpen}
        sx={{
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          cursor: 'zoom-in',
          // White paper in the drawing multiplies into the page, so the portrait has no edge at all.
          mixBlendMode: 'multiply',
          WebkitMaskImage: PORTRAIT_MASK,
          maskImage: PORTRAIT_MASK,
          WebkitMaskComposite: 'source-in',
          maskComposite: 'intersect',
          animation: `${portraitFadeIn} 0.6s ease-out`,
        }}
      />
    ) : (
      <UserAvatar
        src={participant?.avatarUrl || ''}
        gender={participant?.gender}
        fallbackText={participant?.displayName}
        variant="rounded"
        sx={{
          width: '100%',
          height: '100%',
          borderRadius: '24px',
          border: `2px solid ${INK}`,
          filter: 'saturate(0.85)',
          boxShadow: '0 10px 24px rgba(43, 43, 43, 0.12)',
        }}
      />
    )}
    {generating ? (
      <BoxAny
        sx={{
          position: 'absolute',
          inset: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          bgcolor: 'rgba(251, 249, 244, 0.55)',
          borderRadius: '24px',
        }}
      >
        <CircularProgress size={28} sx={{ color: INK }} />
      </BoxAny>
    ) : null}
  </BoxAny>
);

export const ChatRoom4D: React.FC<ChatRoom4DProps> = ({
  chatId,
  messages,
  leftParticipant,
  rightParticipant,
  hasOlderMessages,
  onLoadOlderMessages,
  isComposing = false,
  onGenerateFromText,
  imageGroups,
  imageGroupIndexByUrl,
  mediaReferenceNumberByMessageId,
}) => {
  const { t } = useLanguage();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
  const stageRef = useRef<HTMLDivElement | null>(null);
  const touchStartXRef = useRef<number | null>(null);
  const pendingBackMessageIdRef = useRef<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const activeChatIdRef = useRef(chatId);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const [pendingState, setPendingState] = useState<{ chatId: string; value: PendingBackground | null }>(
    () => ({ chatId, value: readPendingBackground(chatId) })
  );
  const [generatingChatId, setGeneratingChatId] = useState<string | null>(null);
  /** A message id inside the panel being viewed; null follows the latest panel. */
  const [currentMessageId, setCurrentMessageId] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<{ images: string[]; index: number; groupIndex?: number } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  /** The scene prompt the user edited and saved; the next drawing in that chat uses it. */
  const [savedPlan, setSavedPlan] = useState<ScenePlan | null>(null);
  /** The scene prompt open in the editor. */
  const [promptDraft, setPromptDraft] = useState<ScenePlan | null>(null);
  // Same list as the 3D room's history, minus the scene pictures that only feed the comic.
  const historyMessages = useMemo(() => messages.filter((message) => isRenderable(message) && !isDraft(message)), [messages]);
  const mentionableNames = useMemo(
    () => [leftParticipant?.displayName, rightParticipant?.displayName].filter((name): name is string => Boolean(name)),
    [leftParticipant?.displayName, rightParticipant?.displayName]
  );

  useEffect(() => {
    ensureComicFont();
  }, []);

  useEffect(() => {
    activeChatIdRef.current = chatId;
    setPendingState({ chatId, value: readPendingBackground(chatId) });
    setCurrentMessageId(null);
    setNotice(null);
    setPromptDraft(null);
    pendingBackMessageIdRef.current = null;
  }, [chatId]);

  useEffect(() => () => {
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
  }, []);

  useEffect(() => {
    const node = stageRef.current;
    if (!node) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) setStageSize({ width: rect.width, height: rect.height });
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const showNotice = useCallback((text: string) => {
    setNotice(text);
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 4000);
  }, []);

  const panels = useMemo(() => buildPanels(messages, rightParticipant?.userId), [messages, rightParticipant?.userId]);

  // Typing or sending a message always brings the reader back to the newest panel.
  useEffect(() => {
    if (isComposing) setCurrentMessageId(null);
  }, [isComposing]);

  const latestMessage = messages.length > 0 ? messages[messages.length - 1] : null;
  const latestIsMine = Boolean(
    latestMessage && rightParticipant?.userId && latestMessage.senderId === rightParticipant.userId
  );
  const latestMessageId = latestMessage?.id;
  useEffect(() => {
    if (latestIsMine) setCurrentMessageId(null);
  }, [latestIsMine, latestMessageId]);

  // Each panel shows the newest background stamped on any message up to it, so paging back replays
  // the scenes as they were; the stamp travels with the message, so both people see the same one.
  const { backgroundByPanel, sentBackground } = useMemo(() => {
    const byPanel: Record<string, ChatBackground | null> = {};
    let current: ChatBackground | null = null;
    // Only messages the server accepted count as shared; a failed send must not drop a new scene.
    let sent: ChatBackground | null = null;
    messages.forEach((message) => {
      const stamped = backgroundOf(message);
      current = newerBackground(current, stamped);
      if (!message.id.startsWith('pending_')) sent = newerBackground(sent, stamped);
      if (isRenderable(message)) byPanel[message.id] = current;
    });
    return { backgroundByPanel: byPanel, sentBackground: sent as ChatBackground | null };
  }, [messages]);

  // A scene drawn here shows at once on this side; once a sent message carries it (or a newer one) it is shared.
  const pending = pendingState.chatId === chatId ? pendingState.value : null;
  const livePending = pending && !(sentBackground && sentBackground.at >= pending.background.at) ? pending : null;
  useEffect(() => {
    if (pending && !livePending) {
      writePendingBackground(chatId, null);
      setPendingState({ chatId, value: null });
    }
  }, [chatId, livePending, pending]);

  const lastIndex = panels.length - 1;
  const lastSentPanelIdRef = useRef<string | undefined>(undefined);
  lastSentPanelIdRef.current = [...panels].reverse().find((candidate) => !candidate.id.startsWith('draft_'))?.id;
  useEffect(() => {
    const onBackground = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== chatId) return;
      const received = readPendingBackground(chatId);
      if (!received) return;
      const value = received.afterId ? received : { ...received, afterId: lastSentPanelIdRef.current };
      if (value !== received) writePendingBackground(chatId, value);
      setPendingState({ chatId, value });
    };
    window.addEventListener(BACKGROUND_EVENT, onBackground);
    return () => window.removeEventListener(BACKGROUND_EVENT, onBackground);
  }, [chatId]);
  const locatedIndex = currentMessageId
    ? panels.findIndex((panel) => panel.messageIds.includes(currentMessageId))
    : -1;
  const index = locatedIndex >= 0 ? locatedIndex : lastIndex;
  const panel = index >= 0 ? panels[index] : null;

  const pendingFrom = livePending
    ? (() => {
        const found = panels.findIndex((candidate) => candidate.id === livePending.afterId);
        return found >= 0 ? found : lastIndex;
      })()
    : -1;
  const backgroundAt = useCallback((at: number): ChatBackground | null => {
    const target = panels[at];
    if (!target) return null;
    const stamped = backgroundByPanel[target.id] ?? null;
    return livePending && pendingFrom >= 0 && at >= pendingFrom ? newerBackground(stamped, livePending.background) : stamped;
  }, [backgroundByPanel, livePending, panels, pendingFrom]);
  const panelBackground = panel ? backgroundAt(index) : null;
  const panelScene = sceneFor(panelBackground, leftParticipant?.userId, rightParticipant?.userId);
  const isGenerating = generatingChatId === chatId;
  const hasSavedPrompt = savedPlan?.chatId === chatId;

  const goTo = useCallback((target: number) => {
    if (panels.length === 0) return;
    const clamped = Math.min(Math.max(target, 0), panels.length - 1);
    setCurrentMessageId(clamped === panels.length - 1 ? null : panels[clamped].id);
  }, [panels]);

  const goPrev = useCallback(() => {
    if (index > 0) {
      goTo(index - 1);
      return;
    }
    if (!hasOlderMessages || loadingOlder || !panel) return;
    pendingBackMessageIdRef.current = panel.id;
    setLoadingOlder(true);
    onLoadOlderMessages()
      .catch((error) => {
        console.error('Failed to load older messages:', error);
        pendingBackMessageIdRef.current = null;
      })
      .finally(() => setLoadingOlder(false));
  }, [goTo, hasOlderMessages, index, loadingOlder, onLoadOlderMessages, panel]);

  const goNext = useCallback(() => goTo(index + 1), [goTo, index]);

  // After older history arrives, step back one panel from where the reader was.
  useEffect(() => {
    const pendingId = pendingBackMessageIdRef.current;
    if (!pendingId || loadingOlder) return;
    pendingBackMessageIdRef.current = null;
    const found = panels.findIndex((candidate) => candidate.messageIds.includes(pendingId));
    if (found > 0) {
      setCurrentMessageId(panels[found - 1].id);
    } else if (found === 0) {
      setCurrentMessageId(panels[0].id === panels[lastIndex]?.id ? null : panels[0].id);
    }
  }, [lastIndex, loadingOlder, panels]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
      if (lightbox) return;
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        goPrev();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        goNext();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [goNext, goPrev, lightbox]);

  /** Everything a new scene is drawn from; null (with a notice when useful) when one can't be drawn yet. */
  const sceneContext = useCallback(() => {
    if (panels.length === 0) return null;
    const leftAvatar = leftParticipant?.avatarUrl?.trim();
    const rightAvatar = rightParticipant?.avatarUrl?.trim();
    const leftUserId = leftParticipant?.userId;
    const rightUserId = rightParticipant?.userId;
    if (!leftAvatar || !rightAvatar || !leftUserId || !rightUserId) {
      showNotice(t('chat4d.avatarMissing'));
      return null;
    }

    // The scene is drawn from the lines up to the panel being viewed, then shown from the latest panel on.
    const lastSent = panels.reduce((found, candidate, at) => (candidate.id.startsWith('draft_') ? found : at), -1);
    if (lastSent < 0) return null;
    const anchorIndex = Math.min(index, lastSent);
    const anchor = panels[anchorIndex];
    const timeOf = (candidate: ComicPanel) => {
      const own = candidate.turns[candidate.turns.length - 1]?.messages.slice(-1)[0];
      return own ? new Date(own.timestamp).getTime() : NaN;
    };
    const recentFrom = timeOf(anchor) - SCENE_DIALOGUE_WINDOW_MS;
    const recentPanels = panels
      .slice(Math.max(0, anchorIndex - SCENE_DIALOGUE_SIZE + 1), anchorIndex + 1)
      .filter((candidate) => timeOf(candidate) >= recentFrom);
    const currentBackground = backgroundAt(lastSent);
    const previousShot = currentBackground && Date.now() - currentBackground.at <= SCENE_CONTINUITY_MS
      ? shotOf(currentBackground, leftUserId, chatId)
      : undefined;
    return { leftAvatar, rightAvatar, leftUserId, rightUserId, lastSent, recentPanels, previousShot };
  }, [backgroundAt, chatId, index, leftParticipant, panels, rightParticipant, showNotice, t]);

  const planScene = useCallback((): ScenePlan | null => {
    const context = sceneContext();
    if (!context) return null;
    const { recentPanels, previousShot } = context;
    const dialogue = `${sideLines(recentPanels, 'left')} ${sideLines(recentPanels, 'right')}`;
    const shot = directShot(dialogue, previousShot);
    const prompts: ScenePrompts = shot.kind === 'pair'
      ? { pair: buildPairPrompt(recentPanels, shot, previousShot) }
      : { left: buildPortraitPrompt(recentPanels, shot, 'left'), right: buildPortraitPrompt(recentPanels, shot, 'right') };
    return { chatId, shot, prompts };
  }, [chatId, sceneContext]);

  const generatePortraits = useCallback(async () => {
    if (generatingChatId) return;
    const context = sceneContext();
    if (!context) return;
    const { leftAvatar, rightAvatar, leftUserId, rightUserId, lastSent } = context;
    const requestChatId = chatId;
    // A prompt the user edited and saved is drawn as is; otherwise a fresh shot is planned.
    const saved = savedPlan?.chatId === requestChatId ? savedPlan : null;
    const plan = saved ?? planScene();
    if (!plan) return;
    const { shot, prompts } = plan;

    const generateImage = async (avatars: string[], prompt: string, userIds: Array<string | undefined>) => {
      const job = await imageGenerationService.generate({
        sourceType: 'chat_image',
        generationType: 'custom',
        mediaUrl: avatars[0],
        secondaryMediaUrl: avatars[1],
        mediaUrls: avatars,
        primaryUserId: userIds[0],
        secondaryUserId: userIds[1],
        customPrompts: [prompt],
        variationCount: 1,
      });
      const result = await imageGenerationService.pollJobUntilComplete(job.jobId);
      const url = result.results?.generatedUrls?.[0];
      if (result.status !== 'completed' || !url) {
        throw new Error(result.errorMessage || 'Portrait generation failed');
      }
      return url;
    };

    setGeneratingChatId(requestChatId);
    try {
      const at = Date.now();
      let next: ChatBackground | null = null;
      if ('pair' in prompts) {
        try {
          next = {
            at,
            pair: await generateImage([leftAvatar, rightAvatar], prompts.pair, [leftUserId, rightUserId]),
          };
        } catch (error) {
          console.error('Failed to generate pair picture:', error);
        }
      } else {
        const [left, right] = await Promise.allSettled([
          generateImage([leftAvatar], prompts.left, [leftUserId]),
          generateImage([rightAvatar], prompts.right, [rightUserId]),
        ]);
        if (left.status === 'rejected') console.error('Failed to generate left portrait:', left.reason);
        if (right.status === 'rejected') console.error('Failed to generate right portrait:', right.reason);
        // Both portraits belong to one shot; replace them only when both succeed so they always match.
        if (left.status === 'fulfilled' && right.status === 'fulfilled') {
          next = { at, portraits: { [leftUserId]: left.value, [rightUserId]: right.value } };
        }
      }
      if (next) {
        // The saved prompt was for this scene; the next one is planned from the conversation again.
        if (saved) setSavedPlan((current) => (current === saved ? null : current));
        next = { ...next, shot, shotLeft: leftUserId };
        // It becomes the background from the latest panel on; history keeps its scenes.
        // The next message sent from this chat carries it to the other person.
        const nextPending: PendingBackground = { background: next, afterId: panels[lastSent].id };
        writePendingBackground(requestChatId, nextPending);
        announceBackground(requestChatId, next);
        if (activeChatIdRef.current === requestChatId) {
          setPendingState({ chatId: requestChatId, value: nextPending });
          setCurrentMessageId(null);
        }
      } else if (activeChatIdRef.current === requestChatId) {
        showNotice(t('chat4d.failed'));
      }
    } finally {
      setGeneratingChatId((current) => (current === requestChatId ? null : current));
    }
  }, [chatId, generatingChatId, panels, planScene, savedPlan, sceneContext, showNotice, t]);

  const openPromptEditor = useCallback(() => {
    const plan = (savedPlan?.chatId === chatId ? savedPlan : null) ?? planScene();
    if (plan) setPromptDraft(plan);
  }, [chatId, planScene, savedPlan]);

  const savePromptDraft = useCallback(() => {
    if (!promptDraft) return;
    const { prompts } = promptDraft;
    const filled = 'pair' in prompts ? prompts.pair.trim() : prompts.left.trim() && prompts.right.trim();
    if (!filled) return;
    setSavedPlan(promptDraft);
    setPromptDraft(null);
  }, [promptDraft]);

  const onTouchStart = (event: React.TouchEvent) => {
    touchStartXRef.current = event.touches[0]?.clientX ?? null;
  };

  const onTouchEnd = (event: React.TouchEvent) => {
    const startX = touchStartXRef.current;
    touchStartXRef.current = null;
    const endX = event.changedTouches[0]?.clientX;
    if (startX === null || endX === undefined) return;
    const delta = endX - startX;
    if (Math.abs(delta) < 50) return;
    if (delta > 0) goPrev();
    else goNext();
  };

  // Same composition as the 2D room: A top-left with B's words beside, A's words beside B bottom-right.
  // Portraits and bubbles live in separate cells, so a bubble can never cover a face. Each row is as
  // tall as its content, so a long line borrows the room a short reply does not need, and when a bubble
  // still has to scroll the portraits step down in size first.
  const stageW = stageSize.width || window.innerWidth;
  const stageH = stageSize.height;
  const padX = isMobile ? 10 : 28;
  const padTop = isMobile ? 10 : 16;
  const rowGap = isMobile ? 6 : 12;
  // A short stage on a phone means the keyboard is up: drop the paging bar and shrink the pictures so the lines stay visible.
  const keyboardCompact = isMobile && stageH > 0 && stageH < 440;
  const controlsReserve = keyboardCompact ? 12 : CONTROLS_RESERVE_PX;
  const pictureShare = keyboardCompact ? 0.4 : 0.5;
  const available = Math.max(0, stageH - padTop - controlsReserve - rowGap);
  const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
  const portraitTarget = (isMobile ? clamp(stageW * 0.2, 96, 150) : clamp(stageW * 0.14, 110, 220)) * 1.3;
  // Per scene, not per panel: once a long line shrinks the portraits they stay put while paging.
  const fitKey = `${panelScene?.at ?? ''}:${Math.round(stageW)}x${Math.round(stageH)}`;
  const [portraitFit, setPortraitFit] = useState({ key: '', level: 0 });
  const fitLevel = portraitFit.key === fitKey ? portraitFit.level : 0;
  const reportOverflow = useCallback((overflowing: boolean) => {
    if (!overflowing) return;
    setPortraitFit((prev) => {
      const level = prev.key === fitKey ? prev.level : 0;
      return level >= PORTRAIT_FIT_STEPS.length - 1 ? prev : { key: fitKey, level: level + 1 };
    });
  }, [fitKey]);
  const portraitSize = Math.round(Math.max(
    MIN_PORTRAIT_PX,
    Math.min(
      portraitTarget * PORTRAIT_FIT_STEPS[fitLevel] * (panelScene?.left ? DRAWN_PORTRAIT_SCALE : 1),
      available ? available * pictureShare : portraitTarget,
      (stageW - 2 * padX) * 0.45
    )
  ));
  const bubbleCellMax = Math.max(0, available - portraitSize - rowGap);
  const mediaMaxPx = Math.round(clamp(available * 0.3, 56, isMobile ? 110 : 140));

  // Pair shot: the one picture of both sits in the middle of the stage at a size set only by the
  // stage, with an equal band above and below for the lines, so paging never resizes or moves it.
  const pairUrl = panelScene?.pair;
  const pairSide = Math.floor(Math.max(keyboardCompact ? 96 : MIN_PAIR_PX, Math.min(stageW - 2 * padX, available * pictureShare)));
  // The two people's corners sit wide apart, as far out as the picture's width allows.
  const pairColumn = Math.min(stageW - 2 * padX, Math.max(pairSide * 1.9, isMobile ? 320 : 640));
  const pairCenterGap = isMobile ? 24 : Math.max(64, Math.round(pairSide * 0.3));
  // The empty stage beside the column is where a long line gets its extra width.
  const pairWideOutset = Math.floor(clamp(
    PAIR_WIDE_BUBBLE_PX - (pairColumn - pairCenterGap) / 2, 0, Math.max(0, (stageW - 2 * padX - pairColumn) / 2)));

  const leftTurns = panel?.turns.filter((turn) => turn.side === 'left') ?? [];
  const rightTurns = panel?.turns.filter((turn) => turn.side === 'right') ?? [];
  const newTurn = panel?.turns[panel.turns.length - 1];
  // Pair shot: four fixed corners around the picture, A on the left and B on the right as drawn.
  // Each person's lines take turns above and below the picture, so consecutive lines do not sit in one spot.
  const pairPlace = (turn: ComicTurn) => (turn.alt ? 'below' : 'above');
  const pairRows = (['above', 'below'] as const)
    .map((place) => ({
      place,
      left: leftTurns.find((turn) => pairPlace(turn) === place),
      right: rightTurns.find((turn) => pairPlace(turn) === place),
    }));
  // Portrait layout: each bubble cell alternates between hugging its speaker and the far edge.
  const rightNear = !rightTurns[rightTurns.length - 1]?.alt;
  const leftNear = !leftTurns[leftTurns.length - 1]?.alt;
  // Short lines or pictures keep their size; only long bubbles give up room when space runs out.
  const isShortTurn = (turn: ComicTurn) => turn.messages.every((message) => (
    message.messageType === 'text' ? cleanText(message.text).length <= 40 : message.messageType !== 'video'
  ));
  const isShortGroup = (turns: ComicTurn[]) => turns.every(isShortTurn);
  /** One person's recent lines stacked in time order; only the bubble nearest them has a tail. */
  const renderStack = (turns: ComicTurn[], tail: 'up' | 'down') => turns.map((turn, i) => (
    <SpeechBubble
      key={bubbleKey(turn)}
      turn={turn}
      isMobile={isMobile}
      mediaMaxPx={mediaMaxPx}
      imageGroups={imageGroups}
      mediaReferenceNumberByMessageId={mediaReferenceNumberByMessageId}
      onEditImage={editImage}
      onOverflowChange={reportOverflow}
      tail={(tail === 'down' ? i === turns.length - 1 : i === 0) ? tail : 'none'}
      animate={turn === newTurn}
    />
  ));
  const portraitImages = [panelScene?.pair, panelScene?.left, panelScene?.right].filter(Boolean) as string[];
  const openPortrait = (url?: string) => {
    if (url) setLightbox({ images: portraitImages, index: Math.max(0, portraitImages.indexOf(url)) });
  };
  const editImage = (groupIndex: number) => setLightbox({
    images: imageGroups?.map((group) => group.sourceUrl) ?? [],
    index: groupIndex,
    groupIndex,
  });

  const canGoPrev = index > 0 || (hasOlderMessages && !!panel);
  const canGoNext = index >= 0 && index < lastIndex;

  const controlButtonSx = {
    color: INK,
    '&.Mui-disabled': { color: 'rgba(43, 43, 43, 0.25)' },
  };

  const rowSx = {
    flex: '0 1 auto',
    minHeight: portraitSize,
    display: 'flex',
    alignItems: 'stretch',
    gap: isMobile ? 1 : 2,
  };

  const bubbleCellSx = {
    flex: '1 1 0',
    minWidth: 0,
    minHeight: 0,
    maxHeight: bubbleCellMax,
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: `${STACK_GAP_PX}px`,
  };

  const pairCornerSx = {
    flex: '1 1 0',
    minWidth: 0,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
  };

  const renderPairRow = (row: (typeof pairRows)[number]) => {
    const tail = row.place === 'above' ? 'down' : 'up';
    const corner = (turn: ComicTurn | undefined, align: 'flex-start' | 'flex-end') => (
      <BoxAny sx={{ ...pairCornerSx, alignItems: align, justifyContent: row.place === 'above' ? 'flex-end' : 'flex-start' }}>
        {turn ? (
          <SpeechBubble
            key={bubbleKey(turn)}
            turn={turn}
            isMobile={isMobile}
            mediaMaxPx={mediaMaxPx}
            imageGroups={imageGroups}
            mediaReferenceNumberByMessageId={mediaReferenceNumberByMessageId}
            onEditImage={editImage}
            onOverflowChange={reportOverflow}
            tail={tail}
            // Bubbles sit outward, so the tail is on the inner edge, leaning in toward the speaker.
            tailSide={turn.side === 'left' ? 'right' : 'left'}
            wideOutset={pairWideOutset}
            animate={turn === newTurn}
          />
        ) : null}
      </BoxAny>
    );
    return (
      <BoxAny
        key={row.place}
        sx={{
          // Both bands always exist and split the leftover height evenly, whatever they hold.
          flex: '1 1 0',
          minHeight: 0,
          boxSizing: 'border-box',
          display: 'flex',
          alignItems: 'stretch',
          gap: `${pairCenterGap}px`,
          width: '100%',
          maxWidth: pairColumn,
          alignSelf: 'center',
          [row.place === 'above' ? 'pb' : 'pt']: `${TAIL_SPACE_PX}px`,
        }}
      >
        {corner(row.left, 'flex-start')}
        {corner(row.right, 'flex-end')}
      </BoxAny>
    );
  };

  return (
    <BoxAny
      ref={stageRef}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      sx={{
        flexGrow: 1,
        minHeight: 0,
        position: 'relative',
        overflow: 'hidden',
        bgcolor: '#fbf9f4',
        backgroundImage:
          'radial-gradient(circle at 18% 12%, rgba(255,255,255,0.9), transparent 55%)',
        userSelect: 'none',
      }}
    >
      {panel && pairUrl ? (
        // Keyed by layout, not panel, so paging keeps the picture mounted instead of reloading it.
        <BoxAny
          key="pair"
          sx={{
            position: 'absolute',
            inset: 0,
            boxSizing: 'border-box',
            px: `${padX}px`,
            pt: `${padTop}px`,
            pb: `${controlsReserve}px`,
            display: 'flex',
            flexDirection: 'column',
            gap: `${rowGap}px`,
          }}
        >
          {pairRows.filter((row) => row.place === 'above').map(renderPairRow)}
          <BoxAny
            sx={{
              flex: '0 0 auto',
              height: pairSide,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <BoxAny
              data-comic-portrait="pair"
              sx={{ position: 'relative', width: pairSide, height: pairSide }}
            >
              <BoxAny
                key={pairUrl}
                component="img"
                src={pairUrl}
                alt=""
                draggable={false}
                onClick={() => openPortrait(pairUrl)}
                sx={{
                  width: '100%',
                  height: '100%',
                  objectFit: 'cover',
                  cursor: 'zoom-in',
                  mixBlendMode: 'multiply',
                  WebkitMaskImage: PORTRAIT_MASK,
                  maskImage: PORTRAIT_MASK,
                  WebkitMaskComposite: 'source-in',
                  maskComposite: 'intersect',
                  animation: `${portraitFadeIn} 0.6s ease-out`,
                }}
              />
              {isGenerating ? (
                <BoxAny sx={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <CircularProgress size={32} sx={{ color: INK }} />
                </BoxAny>
              ) : null}
            </BoxAny>
          </BoxAny>
          {pairRows.filter((row) => row.place === 'below').map(renderPairRow)}
        </BoxAny>
      ) : panel ? (
        <BoxAny
          key="portraits"
          sx={{
            position: 'absolute',
            inset: 0,
            boxSizing: 'border-box',
            px: `${padX}px`,
            pt: `${padTop}px`,
            pb: `${controlsReserve}px`,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            gap: `${rowGap}px`,
          }}
        >
          <BoxAny sx={{ ...rowSx, flexShrink: isShortGroup(rightTurns) ? 0 : 1 }}>
            <Portrait
              align="flex-end"
              side="left"
              participant={leftParticipant}
              url={panelScene?.left}
              size={portraitSize}
              generating={isGenerating}
              onOpen={() => openPortrait(panelScene?.left)}
            />
            <BoxAny sx={{ ...bubbleCellSx, justifyContent: rightNear ? 'flex-end' : 'flex-start', alignItems: 'flex-end', pb: `${TAIL_SPACE_PX}px` }}>
              {renderStack(rightTurns, 'down')}
            </BoxAny>
          </BoxAny>
          <BoxAny sx={{ ...rowSx, flexShrink: isShortGroup(leftTurns) ? 0 : 1 }}>
            <BoxAny sx={{ ...bubbleCellSx, justifyContent: leftNear ? 'flex-start' : 'flex-end', alignItems: 'flex-start', pt: `${TAIL_SPACE_PX}px` }}>
              {renderStack(leftTurns, 'up')}
            </BoxAny>
            <Portrait
              align="flex-start"
              side="right"
              participant={rightParticipant}
              url={panelScene?.right}
              size={portraitSize}
              generating={isGenerating}
              onOpen={() => openPortrait(panelScene?.right)}
            />
          </BoxAny>
        </BoxAny>
      ) : (
        <BoxAny
          sx={{
            position: 'absolute',
            top: '30%',
            left: 0,
            right: 0,
            textAlign: 'center',
            fontFamily: COMIC_FONT,
            fontSize: '1.2rem',
            color: 'rgba(43, 43, 43, 0.6)',
          }}
        >
          {t('chat.noMessages')}
        </BoxAny>
      )}

      {notice ? (
        <BoxAny
          sx={{
            position: 'absolute',
            bottom: 68,
            left: '50%',
            transform: 'translateX(-50%)',
            px: 2,
            py: 0.75,
            bgcolor: 'rgba(255,255,255,0.95)',
            border: `1.5px solid ${INK}`,
            borderRadius: '14px',
            fontFamily: COMIC_FONT,
            fontSize: '0.95rem',
            whiteSpace: 'nowrap',
            animation: `${fadeIn} 0.2s ease-out`,
          }}
        >
          {notice}
        </BoxAny>
      ) : null}

      {!keyboardCompact ? (
      <BoxAny
        sx={{
          position: 'absolute',
          bottom: 12,
          left: '50%',
          transform: 'translateX(-50%)',
          display: 'flex',
          alignItems: 'center',
          gap: 0.5,
          px: 1,
          py: 0.25,
          bgcolor: 'rgba(255, 255, 255, 0.9)',
          border: `1.5px solid ${INK}`,
          borderRadius: 999,
          boxShadow: '0 4px 14px rgba(43, 43, 43, 0.12)',
          backdropFilter: 'blur(4px)',
        }}
      >
        <Tooltip title={t('chat4d.prev')}>
          <span>
            <IconButton size="small" onClick={goPrev} disabled={!canGoPrev || loadingOlder} sx={controlButtonSx} aria-label={t('chat4d.prev')}>
              {loadingOlder ? <CircularProgress size={18} sx={{ color: INK }} /> : <ChevronLeft />}
            </IconButton>
          </span>
        </Tooltip>
        <Tooltip title={isGenerating ? t('chat4d.generating') : t('chat4d.change')}>
          <span>
            <IconButton
              size="small"
              onClick={() => { void generatePortraits(); }}
              disabled={!panel || isGenerating}
              sx={controlButtonSx}
              aria-label={t('chat4d.change')}
            >
              {isGenerating ? <CircularProgress size={18} sx={{ color: INK }} /> : <BrushIcon fontSize="small" />}
            </IconButton>
          </span>
        </Tooltip>
        <Tooltip title={hasSavedPrompt ? t('chat4d.promptSaved') : t('chat4d.prompt')}>
          <span>
            <IconButton
              size="small"
              onClick={openPromptEditor}
              disabled={!panel || isGenerating}
              sx={{ ...controlButtonSx, ...(hasSavedPrompt ? { bgcolor: 'rgba(43, 43, 43, 0.1)' } : {}) }}
              aria-label={t('chat4d.prompt')}
            >
              <EditNoteIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
        <Tooltip title={t('chat4d.next')}>
          <span>
            <IconButton size="small" onClick={goNext} disabled={!canGoNext} sx={controlButtonSx} aria-label={t('chat4d.next')}>
              <ChevronRight />
            </IconButton>
          </span>
        </Tooltip>
      </BoxAny>
      ) : null}

      {lightbox ? (
        <ImageLightbox
          images={lightbox.images}
          initialIndex={lightbox.index}
          groups={lightbox.groupIndex === undefined ? undefined : imageGroups}
          initialGroupIndex={lightbox.groupIndex}
          open
          onClose={() => setLightbox(null)}
        />
      ) : null}

      <Dialog open={Boolean(promptDraft)} onClose={() => setPromptDraft(null)} fullWidth maxWidth="md">
        <DialogTitle>{t('chat4d.prompt')}</DialogTitle>
        <DialogContent>
          {promptDraft && 'pair' in promptDraft.prompts ? (
            <TextField
              value={promptDraft.prompts.pair}
              onChange={(event) => setPromptDraft({ ...promptDraft, prompts: { pair: event.target.value } })}
              multiline
              minRows={8}
              maxRows={20}
              fullWidth
              autoFocus
              sx={{ mt: 1 }}
            />
          ) : promptDraft ? (
            (['left', 'right'] as const).map((side) => {
              const prompts = promptDraft.prompts as { left: string; right: string };
              const participant = side === 'left' ? leftParticipant : rightParticipant;
              return (
                <TextField
                  key={side}
                  label={participant?.displayName || t(side === 'left' ? 'chat4d.promptLeft' : 'chat4d.promptRight')}
                  value={prompts[side]}
                  onChange={(event) => setPromptDraft({ ...promptDraft, prompts: { ...prompts, [side]: event.target.value } })}
                  multiline
                  minRows={6}
                  maxRows={16}
                  fullWidth
                  autoFocus={side === 'left'}
                  sx={{ mt: 2 }}
                />
              );
            })
          ) : null}
        </DialogContent>
        <DialogActions>
          <Button
            onClick={() => {
              const plan = planScene();
              if (plan) setPromptDraft(plan);
            }}
          >
            {t('chat4d.promptRegenerate')}
          </Button>
          {hasSavedPrompt ? (
            <Button
              color="error"
              onClick={() => {
                setSavedPlan(null);
                setPromptDraft(null);
              }}
            >
              {t('chat4d.promptDiscard')}
            </Button>
          ) : null}
          <BoxAny sx={{ flex: 1 }} />
          <Button onClick={() => setPromptDraft(null)}>{t('common.cancel')}</Button>
          <Button
            variant="contained"
            onClick={savePromptDraft}
            disabled={!promptDraft || ('pair' in promptDraft.prompts
              ? !promptDraft.prompts.pair.trim()
              : !promptDraft.prompts.left.trim() || !promptDraft.prompts.right.trim())}
          >
            {t('common.save')}
          </Button>
        </DialogActions>
      </Dialog>

      <Tooltip title={t('chat.room.history')}>
        <IconButton
          size="small"
          onClick={() => setHistoryOpen((open) => !open)}
          aria-label={t('chat.room.history')}
          aria-expanded={historyOpen}
          sx={{
            position: 'absolute', zIndex: 35, top: 12, right: 12,
            width: 32, height: 32, color: 'text.primary',
            bgcolor: 'background.paper',
            border: '1px solid', borderColor: historyOpen ? 'primary.main' : 'divider',
            boxShadow: historyOpen ? `inset 0 0 0 1px ${theme.palette.primary.main}` : 'none',
            '&:hover': { bgcolor: 'action.hover' },
          }}
        >
          <HistoryIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      {historyOpen ? (
        <MessageHistory
          messages={historyMessages}
          meId={rightParticipant?.userId}
          mentionableNames={mentionableNames}
          hasOlderMessages={hasOlderMessages}
          onLoadOlderMessages={onLoadOlderMessages}
          onGenerateFromText={onGenerateFromText}
          imageGroups={imageGroups}
          imageGroupIndexByUrl={imageGroupIndexByUrl}
          mediaReferenceNumberByMessageId={mediaReferenceNumberByMessageId}
          onClose={() => setHistoryOpen(false)}
        />
      ) : null}
    </BoxAny>
  );
};
