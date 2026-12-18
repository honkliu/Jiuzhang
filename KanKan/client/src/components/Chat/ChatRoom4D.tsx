import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Box, CircularProgress, IconButton, Tooltip, useMediaQuery, useTheme } from '@mui/material';
import { ChevronLeft, ChevronRight, Brush as BrushIcon, BrokenImage as BrokenImageIcon, History as HistoryIcon } from '@mui/icons-material';
import { keyframes } from '@emotion/react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { UserAvatar } from '@/components/Shared/UserAvatar';
import { ImageLightbox } from '@/components/Shared/ImageLightbox';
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
/** Longer lines in an ellipse wrap into its corners and look clipped, so only short ones get one. */
const COMPACT_BUBBLE_MAX_CHARS = 16;
// How a bubble that overflows its cell adapts, in order: widen to the whole cell, then smaller type.
const BUBBLE_FIT_STEPS = [
  { wide: false, scale: 1 },
  { wide: true, scale: 1 },
  { wide: true, scale: 0.9 },
  { wide: true, scale: 0.8 },
  { wide: true, scale: 0.72 },
  { wide: true, scale: 0.65 },
];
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
  imageGroups?: Array<{ sourceUrl: string; messageId: string; canEdit: boolean }>;
  imageGroupIndexByUrl?: Record<string, number>;
}

const getMediaUrl = (message: Message) => message.thumbnailUrl || message.mediaUrl || '';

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
  { pattern: /雨|下雨|伞|\b(?:rain|umbrella)/gi, location: 'a cozy cafe by a large rainy window', setting: 'indoor' },
  { pattern: /咖啡|拿铁|奶茶|\b(?:cafe|coffee|latte|tea)/gi, location: 'a small quiet cafe with a window and a round table', setting: 'indoor' },
  { pattern: /做饭|厨房|菜|煮|炒|\b(?:cook|kitchen|recipe)/gi, location: 'a bright home kitchen with simple shelves', setting: 'indoor' },
  { pattern: /吃饭|餐厅|饭店|火锅|晚餐|午饭|\b(?:dinner|lunch|restaurant)/gi, location: 'a simple neighborhood restaurant', setting: 'indoor' },
  { pattern: /公园|散步|跑步|花|树|\b(?:park|walk|jog)/gi, location: 'a quiet park path with a few trees', setting: 'outdoor' },
  { pattern: /海|沙滩|\b(?:beach|sea|ocean)/gi, location: 'a calm beach with a soft horizon line', setting: 'outdoor' },
  { pattern: /学校|上课|老师|作业|考试|教室|\b(?:school|class|homework|exam|teacher)/gi, location: 'a sunny school classroom', setting: 'indoor' },
  { pattern: /公司|上班|开会|老板|加班|同事|\b(?:office|meeting|work|boss)/gi, location: 'a bright modern office by a window', setting: 'indoor' },
  { pattern: /地铁|公交|车站|火车|机场|\b(?:subway|bus|train|station|airport)/gi, location: 'a quiet train station platform', setting: 'outdoor' },
  { pattern: /商场|超市|买|逛街|\b(?:shop|store|mall|buy)/gi, location: 'a small neighborhood shop street', setting: 'outdoor' },
  { pattern: /书|图书馆|\b(?:library|book)/gi, location: 'a calm library with tall bookshelves', setting: 'indoor' },
  { pattern: /借|盐|门|邻居|敲|\b(?:borrow|door|neighbor|knock)/gi, location: 'the doorway of a small apartment', setting: 'indoor' },
  { pattern: /晚安|睡|夜|星|月亮|\b(?:night|sleep|star|moon)/gi, location: 'a quiet street at dusk under soft streetlights', setting: 'outdoor' },
];
const DEFAULT_LOCATION = { location: 'a cozy, bright everyday apartment living room with a window', setting: 'indoor' as Setting };
/** Calm places a conversation can drift to when the dialogue names none. */
const WANDER_LOCATIONS: Array<{ location: string; setting: Setting }> = [
  DEFAULT_LOCATION,
  { location: 'a quiet park path with a few trees', setting: 'outdoor' },
  { location: 'a small quiet cafe with a window and a round table', setting: 'indoor' },
  { location: 'a sunny apartment balcony with a few potted plants', setting: 'outdoor' },
  { location: 'a quiet tree-lined street with low houses', setting: 'outdoor' },
  { location: 'a riverside walkway with a simple railing', setting: 'outdoor' },
];

const POSES: Array<{ id: string; text: string; where?: Setting }> = [
  { id: 'gesture', text: 'leaning forward a little, one hand gesturing while talking' },
  { id: 'chin', text: 'resting the chin on one hand, listening' },
  { id: 'arms', text: 'arms loosely crossed, relaxed' },
  { id: 'wave', text: 'waving one hand' },
  { id: 'head', text: 'one hand rubbing the back of the head' },
  { id: 'point', text: 'pointing to the side with one finger' },
  { id: 'pockets', text: 'hands in the pockets, half turned', where: 'outdoor' },
  { id: 'lean', text: 'leaning against a wall or window frame' },
  { id: 'sit', text: 'sitting at a table, both forearms resting on it', where: 'indoor' },
  { id: 'phone', text: 'looking up from a phone held in one hand' },
  { id: 'thumb', text: 'giving a small thumbs-up' },
];

/** Framing ids; `FRAMING_TEXT` spells each one out so the model actually follows it. */
const FRAMINGS = ['chest-up', 'waist-up', 'three-quarter', 'full-body'];
const FRAMING_TEXT: Record<string, string> = {
  'chest-up': 'chest-up close shot',
  'waist-up': 'waist-up shot',
  'three-quarter': 'three-quarter body shot, from head to knees',
  'full-body': 'full body shot from head to feet with the shoes visible, a little more of the place around',
};
const framingText = (framing: string) => FRAMING_TEXT[framing] ?? framing;

/** Two-person shots; the left person always stays left and the right person right, matching the bubbles. */
const STAGINGS: Array<{ id: string; text: string; where?: Setting }> = [
  { id: 'face', text: 'standing face to face at a comfortable distance, turned toward each other, talking with natural hand gestures' },
  { id: 'sit-side', text: 'sitting side by side on a simple bench, sofa or low step that fits the place, half turned toward each other' },
  { id: 'walk', text: 'walking side by side, the left person half a step ahead and looking back over the shoulder at the right person', where: 'outdoor' },
  { id: 'lean', text: 'both leaning back against a low railing, counter or wall, standing close and half turned toward each other' },
  { id: 'table', text: 'both sitting across a small table from each other, turned toward each other', where: 'indoor' },
  { id: 'point', text: 'standing close, the left person pointing at something while the right person turns to look' },
  { id: 'selfie', text: 'standing shoulder to shoulder, the left person holding up a phone to take a selfie of them both' },
];
/** Chance that a new take is two separate portraits instead of one picture of both people. */
const PORTRAITS_SHOT_CHANCE = 0.3;
/** Lower chance right after a portraits shot, so separate portraits rarely come twice in a row. */
const PORTRAITS_SHOT_REPEAT_CHANCE = 0.12;

const PROP_RULES: Array<{ pattern: RegExp; prop: string }> = [
  { pattern: /咖啡|拿铁|奶茶|\b(?:coffee|latte|tea)/i, prop: 'a paper coffee cup' },
  { pattern: /雨|伞|\b(?:rain|umbrella)/i, prop: 'a folded umbrella' },
  { pattern: /手机|照片|视频|截图|微信|\b(?:phone|photo|video)/i, prop: 'a phone in one hand' },
  { pattern: /礼物|生日|\b(?:gift|present|birthday)/i, prop: 'a small wrapped gift box' },
  { pattern: /花|\b(?:flower)/i, prop: 'a few flowers' },
  { pattern: /书|作业|\b(?:book|homework)/i, prop: 'a book' },
  { pattern: /盐|借|\b(?:salt|borrow)/i, prop: 'a small jar of salt' },
  { pattern: /猫|\b(?:cat)/i, prop: 'a small cat nearby' },
  { pattern: /狗|\b(?:dog|puppy)/i, prop: 'a small dog nearby' },
  { pattern: /吃|饭|零食|饿|\b(?:eat|food|snack|hungry)/i, prop: 'a small bag of snacks' },
  { pattern: /买|超市|商场|\b(?:shop|buy|mall)/i, prop: 'a paper shopping bag' },
  { pattern: /旅行|行李|出差|\b(?:travel|trip|luggage)/i, prop: 'a small suitcase' },
];
const AMBIENT_PROPS = [
  'a tote bag over one shoulder',
  'a paper cup',
  'a small potted plant nearby',
  'a scarf loosely around the neck',
  'headphones around the neck',
  'a notebook',
];

const MOOD_RULES: Array<{ pattern: RegExp; mood: string }> = [
  { pattern: /对不起|抱歉|不好意思|\b(?:sorry)/i, mood: 'apologetic, a sheepish smile' },
  { pattern: /难过|累|哭|烦|唉|\b(?:sad|tired|upset)/i, mood: 'a bit tired and down' },
  { pattern: /生气|讨厌|哼|\b(?:angry|annoyed)/i, mood: 'playfully pouting, mock-annoyed' },
  { pattern: /哈哈|笑|😂|😄|🤣|\b(?:haha|lol)/i, mood: 'cheerful, laughing' },
  { pattern: /谢谢|感谢|喜欢|爱|想你|❤|\b(?:thanks|love|miss you)/i, mood: 'warm and a little shy, soft smile' },
  { pattern: /真的吗|什么？|啊？|天哪|！！|\b(?:really|wow)/i, mood: 'surprised, eyebrows raised' },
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

/** The background's shot as this viewer sees it (the drawer's left may be our right). */
const shotOf = (background: ChatBackground, leftUserId: string, chatId: string): SceneShot | undefined => {
  const shot = background.shot ?? readJson<SceneShot>(shotsStorageKey(chatId))[String(background.at)];
  if (!shot?.left || !shot?.right) return undefined;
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
  if (hour >= 5 && hour < 10) return 'soft morning light';
  if (hour >= 10 && hour < 16) return 'flat even daylight';
  if (hour >= 16 && hour < 19) return 'warm late-afternoon light, still bright and airy';
  return 'gentle evening lamp light, the paper still light and airy, not dark';
};

const buildPortraitPrompt = (panels: ComicPanel[], shot: SceneShot, side: Side) => {
  const lines = sideLines(panels, side);
  const allLines = `${sideLines(panels, 'left')} ${sideLines(panels, 'right')}`;
  const portrait = shot[side];
  const pose = POSES.find((item) => item.id === portrait.pose) ?? POSES[0];
  const prop = PROP_RULES.find((rule) => rule.pattern.test(lines))?.prop
    ?? PROP_RULES.find((rule) => rule.pattern.test(allLines))?.prop
    ?? (Math.random() < 0.5 ? pickRandom(AMBIENT_PROPS) : null);
  const mood = MOOD_RULES.find((rule) => rule.pattern.test(lines))?.mood ?? 'relaxed and friendly';
  const lastMessage = panels[panels.length - 1]?.turns.slice(-1)[0]?.messages.slice(-1)[0];
  const hour = new Date(lastMessage ? lastMessage.timestamp : Date.now()).getHours();
  const light = Number.isFinite(hour) ? lightForHour(hour) : 'flat even daylight';
  const facing = side === 'left' ? 'right' : 'left';

  // Tested against Qwen Image 2.1 edit with a single avatar: the portrait keeps the face, obeys the
  // pose/prop lines, and the vignette dissolves into white paper, so it sits on the page without a frame.
  return [
    'Draw one hand-drawn panel from a quiet slice-of-life manga showing only the person from the reference image,',
    `${framingText(portrait.framing)}, body turned slightly toward the ${facing} and looking toward the ${facing}`,
    'as if talking with someone just outside the picture.',
    `Setting: ${shot.location}, only lightly sketched behind them.`,
    `Pose: ${pose.text}.`,
    prop ? `Prop: ${prop}.` : '',
    `Mood: ${mood}.`,
    `Light: ${light}.`,
    // The lines only steer mood and props above; quoting them makes the model letter them into the picture.
    'Style: crisp dark pencil outlines, fine graphite line art with visible pencil grain and light cross-hatching texture on hair and clothes,',
    'soft colored-pencil tint with low saturation in white, pale gray, light beige and faded blue, airy white paper feel,',
    'no dramatic shadows, no glossy, painterly or 3D rendering, not photorealistic.',
    'Composition: the person in the middle of the picture filling most of it; the background is a soft vignette',
    'that dissolves into plain blank white paper toward all four edges, no frame, no border, no panel lines.',
    "Keep the person's face shape, hairstyle, hair color and signature accessories recognizable, drawn as a clean manga character.",
    'No text, no letters, no speech bubbles, no captions, no watermark',
  ].filter(Boolean).join(' ');
};

const PAIR_PROP_RULES: Array<{ pattern: RegExp; prop: string }> = [
  { pattern: /咖啡|拿铁|奶茶|\b(?:coffee|latte|tea)/i, prop: 'each holds a paper coffee cup' },
  { pattern: /手机|照片|视频|截图|微信|\b(?:phone|photo|video)/i, prop: 'one of them shows the other something on a phone' },
];

const buildPairPrompt = (panels: ComicPanel[], shot: SceneShot, previous?: SceneShot) => {
  const leftLines = sideLines(panels, 'left');
  const rightLines = sideLines(panels, 'right');
  const dialogue = `${leftLines} ${rightLines}`;
  const staging = STAGINGS.find((item) => item.id === shot.staging) ?? STAGINGS[0];
  const prop = PAIR_PROP_RULES.find((rule) => rule.pattern.test(dialogue))?.prop
    ?? PROP_RULES.find((rule) => rule.pattern.test(dialogue))?.prop.replace(/^a /, 'one of them has a ')
    ?? (Math.random() < 0.5 ? `one of them has ${pickRandom(AMBIENT_PROPS)}` : null);
  const mood = MOOD_RULES.find((rule) => rule.pattern.test(dialogue))?.mood ?? 'relaxed and friendly';
  const lastMessage = panels[panels.length - 1]?.turns.slice(-1)[0]?.messages.slice(-1)[0];
  const hour = new Date(lastMessage ? lastMessage.timestamp : Date.now()).getHours();
  const light = Number.isFinite(hour) ? lightForHour(hour) : 'flat even daylight';
  const continuity = !previous
    ? ''
    : previous.location === shot.location
      ? 'This is a later moment in the same place as before; they have moved and changed position.'
      : 'This is a later moment of the same day; they have moved on to this new place.';

  // Tested against Qwen Image 2.1 edit with both avatars: faces kept, left/right kept, and the same
  // white-paper vignette as the portraits so the picture sits on the page without a frame.
  return [
    'Draw one hand-drawn panel from a quiet slice-of-life manga showing the person from the first reference image on the left',
    'and the person from the second reference image on the right, together in one picture, talking to each other,',
    `${framingText(shot.framing ?? 'waist-up')}.`,
    `Setting: ${shot.location}, only lightly sketched behind them.`,
    `Staging: ${staging.text}.`,
    prop ? `Prop: ${prop}.` : '',
    `Mood: ${mood}.`,
    `Light: ${light}.`,
    continuity,
    // The lines only steer mood and props above; quoting them makes the model letter them into the picture.
    'Style: crisp dark pencil outlines, fine graphite line art with visible pencil grain and light cross-hatching texture on hair and clothes,',
    'soft colored-pencil tint with low saturation in white, pale gray, light beige and faded blue, airy white paper feel,',
    'no dramatic shadows, no glossy, painterly or 3D rendering, not photorealistic.',
    'Composition: both people together in the middle of the picture filling most of it; the background is a soft vignette',
    'that dissolves into plain blank white paper toward all four edges, no frame, no border, no panel lines.',
    "Keep each person's face shape, hairstyle, hair color and signature accessories recognizable, drawn as clean manga characters.",
    'The left person stays on the left side of the picture and the right person on the right side.',
    'No text, no letters, no speech bubbles, no captions, no watermark',
  ].filter(Boolean).join(' ');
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
const BubbleTail: React.FC<{ side: Side; direction: 'up' | 'down'; compact: boolean }> = ({ side, direction, compact }) => {
  const up = direction === 'up';
  const edge = side === 'left' ? 'left' : 'right';
  return (
    <BoxAny
      component="svg"
      viewBox="0 0 30 34"
      sx={{
        position: 'absolute',
        [up ? 'bottom' : 'top']: compact ? 'calc(100% - 7px)' : 'calc(100% - 2px)',
        [edge]: compact ? '30%' : '20%',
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
  onOpenImage: (images: string[], index: number) => void;
  /** Reports whether the content is taller than the room the bubble was given. */
  onOverflowChange?: (overflowing: boolean) => void;
  /** Defaults to the portrait layout: A's bubble points up at A, B's points down at B. */
  tail?: 'up' | 'down' | 'none';
  /** Which edge the tail sits on and leans toward; defaults to the speaker's side. */
  tailSide?: Side;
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

const SpeechBubble: React.FC<SpeechBubbleProps> = ({ turn, isMobile, mediaMaxPx, onOpenImage, onOverflowChange, tail, tailSide, animate }) => {
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  const hasMedia = turn.messages.some((message) => message.messageType !== 'text');
  const drafting = turn.messages.some(isDraft);
  const totalChars = turn.messages.reduce((sum, message) => sum + cleanText(message.text).length, 0);
  const compact = !hasMedia && totalChars <= COMPACT_BUBBLE_MAX_CHARS && turn.messages.length === 1;
  const baseScale = totalChars > 220 ? 0.86 : totalChars > 90 ? 0.93 : 1;
  const images = turn.messages.filter((message) => message.messageType === 'image').map(getMediaUrl);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [moreBelow, setMoreBelow] = useState(false);
  // Text that does not fit its cell first widens the bubble, then steps the font down, so it is read whole.
  const [fitStep, setFitStep] = useState(0);
  const fit = BUBBLE_FIT_STEPS[fitStep];
  const fontScale = baseScale * fit.scale;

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
    const left = compact ? Math.min(...rects.map((rect) => rect.left)) : content.getBoundingClientRect().left;
    const widest = Math.ceil(Math.max(...rects.map((rect) => rect.right)) - left) + 1;
    if (widest < content.clientWidth - 1) content.style.width = `${widest}px`;
  }, [compact, hasMedia]);

  // Text that still does not fit after the last fit step stays scrollable (no visible bar); a fading last line shows there is more.
  const updateMoreBelow = useCallback(() => {
    const node = scrollRef.current;
    if (!node) return;
    const overflowing = node.scrollHeight > node.clientHeight + 1;
    if (overflowing && fitStep < BUBBLE_FIT_STEPS.length - 1) {
      setFitStep(fitStep + 1);
      return;
    }
    setMoreBelow(node.scrollTop + node.clientHeight < node.scrollHeight - 2);
    onOverflowChange?.(overflowing);
  }, [fitStep, onOverflowChange]);

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (!scroller || !content) return;
    const update = () => {
      hugText();
      updateMoreBelow();
    };
    const onWindowResize = () => setFitStep(0);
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
        maxWidth: fit.wide ? '100%' : isMobile ? '90%' : 'min(100%, 420px)',
        minWidth: compact ? 72 : 0,
        color: '#1f1f1f',
        borderRadius: compact ? '50%' : '22px',
        px: compact ? (isMobile ? 2 : 2.5) : (isMobile ? 1.25 : 1.6),
        py: compact ? (isMobile ? 1.1 : 1.35) : (isMobile ? 0.75 : 0.9),
        '&::before': {
          content: '""',
          position: 'absolute',
          inset: 0,
          zIndex: 0,
          borderRadius: 'inherit',
          bgcolor: '#fff',
          border: `${INK_STROKE}px ${drafting ? 'dashed' : 'solid'} ${INK}`,
        },
        opacity: drafting ? 0.85 : 1,
        fontFamily: COMIC_FONT,
        fontSize: `${(isMobile ? 0.95 : 1.02) * fontScale}rem`,
        lineHeight: 1.5,
        letterSpacing: '0.03em',
        animation: animate === false ? 'none' : `${fadeIn} 0.28s ease-out`,
      }}
    >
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
            alignItems: compact ? 'center' : 'stretch',
            textAlign: compact ? 'center' : 'left',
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
                    const imageUrl = getMediaUrl(imageMessage);
                    if (failedImages[imageMessage.id]) return <MissingImage key={imageMessage.id} />;
                    return (
                      <BoxAny
                        key={imageMessage.id}
                        component="img"
                        src={imageUrl}
                        alt=""
                        onClick={() => onOpenImage(images, Math.max(0, images.indexOf(imageUrl)))}
                        onError={() => setFailedImages((prev) => ({ ...prev, [imageMessage.id]: true }))}
                        sx={{
                          maxWidth: '100%',
                          maxHeight: mediaMaxPx,
                          borderRadius: '10px',
                          border: `1.5px solid ${INK}`,
                          cursor: 'zoom-in',
                        }}
                      />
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
                    '& pre, & code': { fontFamily: 'monospace', fontSize: '0.85em', whiteSpace: 'pre-wrap' },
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
                sx={{ color: 'inherit', fontSize: '0.9em', wordBreak: 'break-all' }}
              >
                📎 {message.fileName || 'file'}
              </BoxAny>
            );
          })}
        </BoxAny>
      </BoxAny>
      {tail === 'none' ? null : (
        <BubbleTail side={tailSide ?? turn.side} direction={tail ?? (turn.side === 'left' ? 'up' : 'down')} compact={compact} />
      )}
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
  const [lightbox, setLightbox] = useState<{ images: string[]; index: number } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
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

  const generatePortraits = useCallback(async () => {
    if (panels.length === 0 || generatingChatId) return;
    const leftAvatar = leftParticipant?.avatarUrl?.trim();
    const rightAvatar = rightParticipant?.avatarUrl?.trim();
    const leftUserId = leftParticipant?.userId;
    const rightUserId = rightParticipant?.userId;
    if (!leftAvatar || !rightAvatar || !leftUserId || !rightUserId) {
      showNotice(t('chat4d.avatarMissing'));
      return;
    }

    // The scene is drawn from the lines up to the panel being viewed, then shown from the latest panel on.
    const requestChatId = chatId;
    const lastSent = panels.reduce((found, candidate, at) => (candidate.id.startsWith('draft_') ? found : at), -1);
    if (lastSent < 0) return;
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
      ? shotOf(currentBackground, leftUserId, requestChatId)
      : undefined;
    const dialogue = `${sideLines(recentPanels, 'left')} ${sideLines(recentPanels, 'right')}`;
    const shot = directShot(dialogue, previousShot);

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
      if (shot.kind === 'pair') {
        try {
          next = {
            at,
            pair: await generateImage(
              [leftAvatar, rightAvatar],
              buildPairPrompt(recentPanels, shot, previousShot),
              [leftUserId, rightUserId]
            ),
          };
        } catch (error) {
          console.error('Failed to generate pair picture:', error);
        }
      } else {
        const [left, right] = await Promise.allSettled([
          generateImage([leftAvatar], buildPortraitPrompt(recentPanels, shot, 'left'), [leftUserId]),
          generateImage([rightAvatar], buildPortraitPrompt(recentPanels, shot, 'right'), [rightUserId]),
        ]);
        if (left.status === 'rejected') console.error('Failed to generate left portrait:', left.reason);
        if (right.status === 'rejected') console.error('Failed to generate right portrait:', right.reason);
        // Both portraits belong to one shot; replace them only when both succeed so they always match.
        if (left.status === 'fulfilled' && right.status === 'fulfilled') {
          next = { at, portraits: { [leftUserId]: left.value, [rightUserId]: right.value } };
        }
      }
      if (next) {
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
  }, [backgroundAt, chatId, generatingChatId, index, leftParticipant, panels, rightParticipant, showNotice, t]);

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
  const available = Math.max(0, stageH - padTop - CONTROLS_RESERVE_PX - rowGap);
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
      available ? available / 2 : portraitTarget,
      (stageW - 2 * padX) * 0.45
    )
  ));
  const bubbleCellMax = Math.max(0, available - portraitSize - rowGap);
  const mediaMaxPx = Math.round(clamp(available * 0.3, 56, isMobile ? 110 : 140));

  // Pair shot: the one picture of both sits in the middle of the stage at a size set only by the
  // stage, with an equal band above and below for the lines, so paging never resizes or moves it.
  const pairUrl = panelScene?.pair;
  const pairSide = Math.floor(Math.max(MIN_PAIR_PX, Math.min(stageW - 2 * padX, available * 0.5)));
  // The two people's corners sit wide apart, as far out as the picture's width allows.
  const pairColumn = Math.min(stageW - 2 * padX, Math.max(pairSide * 1.9, isMobile ? 320 : 640));
  const pairCenterGap = isMobile ? 24 : Math.max(64, Math.round(pairSide * 0.3));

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
      key={turn.messages[0].id}
      turn={turn}
      isMobile={isMobile}
      mediaMaxPx={mediaMaxPx}
      onOpenImage={openImage}
      onOverflowChange={reportOverflow}
      tail={(tail === 'down' ? i === turns.length - 1 : i === 0) ? tail : 'none'}
      animate={turn === newTurn}
    />
  ));
  const portraitImages = [panelScene?.pair, panelScene?.left, panelScene?.right].filter(Boolean) as string[];
  const openPortrait = (url?: string) => {
    if (url) setLightbox({ images: portraitImages, index: Math.max(0, portraitImages.indexOf(url)) });
  };
  const openImage = (images: string[], imageIndex: number) => setLightbox({ images, index: imageIndex });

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
            key={turn.messages[0].id}
            turn={turn}
            isMobile={isMobile}
            mediaMaxPx={mediaMaxPx}
            onOpenImage={openImage}
            onOverflowChange={reportOverflow}
            tail={tail}
            // Bubbles sit outward, so the tail is on the inner edge, leaning in toward the speaker.
            tailSide={turn.side === 'left' ? 'right' : 'left'}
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
          'radial-gradient(circle at 18% 12%, rgba(255,255,255,0.9), transparent 55%), repeating-linear-gradient(0deg, rgba(120, 110, 90, 0.025) 0px, rgba(120, 110, 90, 0.025) 1px, transparent 1px, transparent 4px)',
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
            pb: `${CONTROLS_RESERVE_PX}px`,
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
            pb: `${CONTROLS_RESERVE_PX}px`,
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
        <Tooltip title={t('chat4d.next')}>
          <span>
            <IconButton size="small" onClick={goNext} disabled={!canGoNext} sx={controlButtonSx} aria-label={t('chat4d.next')}>
              <ChevronRight />
            </IconButton>
          </span>
        </Tooltip>
        <BoxAny sx={{ fontFamily: COMIC_FONT, fontSize: '0.9rem', color: INK, pr: 1, minWidth: 48, textAlign: 'center' }}>
          {panels.length > 0 ? `${index + 1} / ${panels.length}` : '0 / 0'}
        </BoxAny>
      </BoxAny>

      {lightbox ? (
        <ImageLightbox
          images={lightbox.images}
          initialIndex={lightbox.index}
          open
          onClose={() => setLightbox(null)}
        />
      ) : null}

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
          onClose={() => setHistoryOpen(false)}
        />
      ) : null}
    </BoxAny>
  );
};
