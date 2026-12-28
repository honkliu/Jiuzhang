import React, { useEffect, useRef, useState } from 'react';
import { Box, Typography, Paper, useMediaQuery, useTheme } from '@mui/material';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { useLanguage } from '@/i18n/LanguageContext';
import { FiberManualRecord as FiberManualRecordIcon } from '@mui/icons-material';
import { Message } from '@/services/chat.service';
import { UserAvatar } from '@/components/Shared/UserAvatar';
import { ImageHoverPreview } from '@/components/Shared/ImageHoverPreview';
import { ImageLightbox } from '@/components/Shared/ImageLightbox';
import { useSettings } from '@/settings/SettingsContext';
import { VoiceMessageBubble } from '@/components/Chat/VoiceMessageBubble';
import { SelectedTextMenu } from '@/components/Shared/SelectedTextMenu';
import { MediaReferenceBadge } from '@/components/Shared/MediaReferenceBadge';
import { mermaidComponents, remarkMermaid } from '@/components/Shared/MermaidDiagram';
import { findCodeFences, mapOutsideCodeFences } from '@/utils/codeFences';

// Work around TS2590 ("union type too complex") from MUI Box typings in some TS versions.
const BoxAny = Box as any;
const chatImageCacheBust = Date.now().toString(36);

const withChatImageCacheBust = (url: string) => {
  if (!url.startsWith('/uploads/')) {
    return url;
  }

  return `${url}${url.includes('?') ? '&' : '?'}v=${chatImageCacheBust}`;
};

const restorePipesInMath = () => {
  return (tree: any) => {
    const walk = (node: any) => {
      if (!node) return;
      if (node.type === 'inlineMath' || node.type === 'math') {
        if (typeof node.value === 'string') {
          node.value = node.value.replace(/\\\|/g, '|');
        }
      }
      if (Array.isArray(node.children)) {
        node.children.forEach(walk);
      }
    };

    walk(tree);
  };
};

const remarkPlugins = [remarkMath, remarkGfm, restorePipesInMath, remarkMermaid];
const rehypePlugins = [rehypeKatex];
const redTagPattern = /\[red\]([\s\S]*?)\[\/red\]/gi;

/**
 * Re-inflate GFM tables that arrived flattened onto a single line.
 *
 * Some LLM providers (or copy-paste paths) strip the newlines between table
 * rows, producing strings like:
 *
 *   "| H1 | H2 | H3 | | :--- | :--- | :--- | | r1c1 | r1c2 | r1c3 |"
 *
 * `remark-gfm` requires each row on its own line, so without this fix it
 * renders the whole thing as one long paragraph with literal pipes.
 *
 * Strategy: only act on lines that contain the GFM alignment row separator
 * (`:---`, `---`, `:---:`, `---:`) AND have at least one ` | | ` join. When
 * both conditions hold, replace ` |(\s+)| ` with ` |\n| ` to reintroduce
 * row boundaries. Code blocks (``` fences) pass through untouched so we
 * don't damage anything that legitimately uses pipes on one line.
 */
const expandFlattenedTables = (input: string): string => {
  if (!input) return input;
  // Quick reject: if neither alignment row pattern nor `| |` join exists, skip.
  if (!/:?-{3,}:?/.test(input) || !/\|\s+\|/.test(input)) return input;

  const out: string[] = [];
  let inFence = false;
  for (const line of input.split('\n')) {
    if (/^```/.test(line.trim())) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }
    const hasAlignRow = /\|\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|/.test(line);
    const hasRowJoin = /\|\s+\|/.test(line);
    if (hasAlignRow && hasRowJoin) {
      // Replace inter-row joins; keep intra-row pipes intact.
      out.push(line.replace(/\|\s+\|/g, '|\n|'));
    } else {
      out.push(line);
    }
  }
  return out.join('\n');
};

/**
 * Peek ahead: does an unescaped closing `$` exist later on the same line
 * (or before the next blank line for block math)? Used to avoid entering
 * math mode on a bare currency `$142.40` or other unmatched dollar sign.
 */
const hasClosingDollar = (input: string, start: number, isDisplay: boolean): boolean => {
  for (let i = start; i < input.length; i++) {
    const ch = input[i];
    if (ch === '\n') {
      if (!isDisplay) return false;
      // Display math may span lines, but a blank line ends it.
      if (input[i + 1] === '\n') return false;
      continue;
    }
    if (ch === '\\' && input[i + 1] === '$') {
      i++; // skip escaped
      continue;
    }
    if (isDisplay && ch === '$' && input[i + 1] === '$') return true;
    if (!isDisplay && ch === '$' && input[i + 1] !== '$') return true;
  }
  return false;
};

const escapePipesInMathForGfm = (input: string): string => {
  let out = '';
  let i = 0;
  let inMath = false;
  let mathDelim: '$' | '$$' = '$';

  while (i < input.length) {
    const ch = input[i];
    const next = input[i + 1];

    if (!inMath) {
      if (ch === '\\' && next === '$') {
        out += input.slice(i, i + 2);
        i += 2;
        continue;
      }

      if (ch === '$') {
        if (next === '$') {
          // Only enter display math mode if a closing `$$` exists ahead.
          if (!hasClosingDollar(input, i + 2, true)) {
            out += '$$';
            i += 2;
            continue;
          }
          inMath = true;
          mathDelim = '$$';
          out += '$$';
          i += 2;
          continue;
        }

        // Only enter inline math mode if a closing `$` exists on the same line.
        // Without this, a currency symbol like `$142.40` in a table cell would
        // start "math mode" and escape every subsequent `|` until end of input,
        // collapsing the whole row's columns into one cell.
        if (!hasClosingDollar(input, i + 1, false)) {
          out += '$';
          i += 1;
          continue;
        }

        inMath = true;
        mathDelim = '$';
        out += '$';
        i += 1;
        continue;
      }

      out += ch;
      i += 1;
      continue;
    }

    if (ch === '\\' && next === '$') {
      out += input.slice(i, i + 2);
      i += 2;
      continue;
    }

    if (mathDelim === '$$' && ch === '$' && next === '$') {
      inMath = false;
      out += '$$';
      i += 2;
      continue;
    }

    if (mathDelim === '$' && ch === '$') {
      inMath = false;
      out += '$';
      i += 1;
      continue;
    }

    if (ch === '|') {
      // Escape pipes inside math so GFM tables keep their column structure.
      out += '\\|';
      i += 1;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
};

const preserveBoundaryWhitespace = (value: string) => value.replace(/ /g, '\u00A0').replace(/\t/g, '\u00A0\u00A0\u00A0\u00A0');

const renderMarkdownFragment = (key: string, text: string, sx?: Record<string, unknown>) => {
  const leadingWhitespace = text.match(/^\s+/)?.[0] ?? '';
  const trailingWhitespace = text.match(/\s+$/)?.[0] ?? '';
  const startIndex = leadingWhitespace.length;
  const endIndex = trailingWhitespace.length > 0 ? text.length - trailingWhitespace.length : text.length;
  const coreText = text.slice(startIndex, endIndex);

  return (
    <BoxAny
      key={key}
      component="span"
      sx={{ whiteSpace: 'break-spaces', '& p': { margin: 0, display: 'inline' }, ...(sx || {}) }}
    >
      {leadingWhitespace ? preserveBoundaryWhitespace(leadingWhitespace) : null}
      {coreText ? (
        <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={mermaidComponents}>
          {mapOutsideCodeFences(coreText, escapePipesInMathForGfm)}
        </ReactMarkdown>
      ) : null}
      {trailingWhitespace ? preserveBoundaryWhitespace(trailingWhitespace) : null}
    </BoxAny>
  );
};

const renderMarkdownWithRedTags = (input: string) => {
  const matches = Array.from(input.matchAll(redTagPattern));
  if (matches.length === 0) {
    return (
      <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={mermaidComponents}>
        {mapOutsideCodeFences(input, escapePipesInMathForGfm)}
      </ReactMarkdown>
    );
  }

  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;

  matches.forEach((match, index) => {
    const matchStart = match.index ?? 0;
    const matchEnd = matchStart + match[0].length;
    const innerText = match[1] ?? '';

    if (matchStart > lastIndex) {
      const plainText = input.slice(lastIndex, matchStart);
      if (plainText) {
        nodes.push(renderMarkdownFragment(`plain-${index}-${matchStart}`, plainText));
      }
    }

    nodes.push(renderMarkdownFragment(`red-${index}-${matchStart}`, innerText, { color: 'error.main', '& a': { color: 'inherit' } }));

    lastIndex = matchEnd;
  });

  if (lastIndex < input.length) {
    const trailingText = input.slice(lastIndex);
    if (trailingText) {
      nodes.push(renderMarkdownFragment(`plain-tail-${lastIndex}`, trailingText));
    }
  }

  return nodes;
};

/** Detect if text contains markdown formatting */
const hasMarkdownSyntax = (text: string): boolean =>
  /^#{1,6}\s/m.test(text) ||          // headings
  /^[-*+]\s/m.test(text) ||            // unordered list
  /^\d+\.\s/m.test(text) ||            // ordered list
  /^```/m.test(text) ||                // code block
  /\*\*.+\*\*/m.test(text) ||          // bold
  /^>/m.test(text) ||                  // blockquote
  /\|.+\|.+\|/m.test(text);           // table

const plainTextSx = {
  whiteSpace: 'pre-wrap' as const,
  minWidth: 0,
  maxWidth: '100%',
  overflowWrap: 'anywhere' as const,
  fontSize: { xs: '0.9375rem', sm: '0.875rem' },
  lineHeight: 1.45,
  '& .katex-display': { margin: '0.5em 0', overflowX: 'auto', overflowY: 'hidden' },
  '& .katex': { fontSize: '1.1em' },
  '& table': { display: 'block', width: '100%', maxWidth: '100%', overflowX: 'auto', borderCollapse: 'collapse', margin: '8px 0' },
  '& th, & td': { border: '1px solid rgba(0,0,0,0.1)', padding: '4px 8px', textAlign: 'left' },
  '& th': { backgroundColor: 'rgba(0,0,0,0.03)', fontWeight: 600 },
  '& code': { backgroundColor: 'rgba(0,0,0,0.05)', padding: '2px 4px', borderRadius: '3px', fontFamily: 'monospace', fontSize: '0.9em' },
  '& pre': { backgroundColor: 'rgba(0,0,0,0.05)', padding: '8px 12px', borderRadius: '4px', overflowX: 'auto', margin: '8px 0' },
  '& pre code': { padding: 0, backgroundColor: 'transparent' },
};

const markdownSx = {
  whiteSpace: 'normal' as const,
  minWidth: 0,
  maxWidth: '100%',
  overflowWrap: 'anywhere' as const,
  fontSize: { xs: '0.9375rem', sm: '0.875rem' },
  lineHeight: 1.45,
  '& .katex-display': { margin: '0.5em 0', overflowX: 'auto', overflowY: 'hidden' },
  '& .katex': { fontSize: '1.1em' },
  '& p': { margin: '0.4em 0' },
  '& p:first-of-type': { marginTop: 0 },
  '& p:last-of-type': { marginBottom: 0 },
  '& h1, & h2, & h3, & h4, & h5, & h6': { margin: '0.6em 0 0.3em' },
  '& h1': { fontSize: '1.3em' },
  '& h2': { fontSize: '1.15em' },
  '& h3': { fontSize: '1.05em' },
  '& ul, & ol': { paddingLeft: '1.5em', margin: '0.3em 0' },
  '& li': { margin: '0.15em 0' },
  '& li > p': { margin: 0, display: 'inline' },
  '& blockquote': { margin: '0.4em 0', paddingLeft: '0.75em', borderLeft: '3px solid rgba(0,0,0,0.15)', color: 'inherit' },
  '& table': { display: 'block', width: '100%', maxWidth: '100%', overflowX: 'auto', borderCollapse: 'collapse', margin: '0.5em 0' },
  '& th, & td': { border: '1px solid rgba(0,0,0,0.1)', padding: '4px 8px', textAlign: 'left' },
  '& th': { backgroundColor: 'rgba(0,0,0,0.03)', fontWeight: 600 },
  '& code': { backgroundColor: 'rgba(0,0,0,0.05)', padding: '2px 4px', borderRadius: '3px', fontFamily: 'monospace', fontSize: '0.9em' },
  '& pre': { backgroundColor: 'rgba(0,0,0,0.05)', padding: '8px 12px', borderRadius: '4px', overflowX: 'auto', margin: '0.5em 0' },
  '& pre code': { padding: 0, backgroundColor: 'transparent' },
  '& hr': { border: 'none', borderTop: '1px solid rgba(0,0,0,0.1)', margin: '0.5em 0' },
};

const compactContentSx = {
  fontSize: '0.75rem',
  lineHeight: 1.4,
  '& p': { margin: '0.2em 0' },
  '& h1, & h2, & h3, & h4, & h5, & h6': { margin: '0.35em 0 0.2em' },
  '& ul, & ol': { paddingLeft: '1.25em', margin: '0.2em 0' },
  '& li': { margin: '0.1em 0' },
  '& blockquote': { margin: '0.25em 0', paddingLeft: '0.5em' },
  '& table': { margin: '0.25em 0' },
  '& th, & td': { padding: '2px 4px' },
  '& code': { padding: '1px 3px' },
  '& pre': { padding: '4px 6px', margin: '0.25em 0' },
};

const denseContentSx = {
  fontSize: '0.84375rem',
  lineHeight: 1.45,
  '& p': { margin: '0.36em 0' },
  '& p:first-of-type': { marginTop: 0 },
  '& p:last-of-type': { marginBottom: 0 },
  '& h1, & h2, & h3, & h4, & h5, & h6': { margin: '0.54em 0 0.27em' },
  '& ul, & ol': { paddingLeft: '1.35em', margin: '0.27em 0' },
  '& li': { margin: '0.135em 0' },
  '& blockquote': { margin: '0.36em 0', paddingLeft: '0.675em' },
  '& table': { margin: '0.45em 0' },
  '& th, & td': { padding: '3.6px 7.2px' },
  '& code': { padding: '1.8px 3.6px' },
  '& pre': { padding: '7.2px 10.8px', margin: '0.45em 0' },
};

/**
 * Match `@Name` against the list of chat participants. Names can contain
 * spaces, so we sort longer names first to prefer the longest match — this
 * keeps `@Bob` from eating part of `@Bob Smith`. Mentions must be preceded
 * by start-of-string or whitespace to avoid matching inside emails.
 */
const findMentionAt = (text: string, startIdx: number, names: string[]): { name: string; end: number } | null => {
  if (text[startIdx] !== '@') return null;
  if (startIdx > 0) {
    const prev = text[startIdx - 1];
    if (prev !== ' ' && prev !== '\n' && prev !== '\t') return null;
  }
  const after = text.slice(startIdx + 1);
  const sorted = [...names].sort((a, b) => b.length - a.length);
  for (const name of sorted) {
    if (after.startsWith(name)) {
      const charAfter = after[name.length];
      // Mention must end at a non-name character to avoid matching prefixes
      // (e.g. don't let "Bob" match inside "Bobby").
      if (
        charAfter === undefined
        || charAfter === ' '
        || charAfter === '\n'
        || charAfter === '\t'
        || /[.,!?;:'"，。！？；：]/.test(charAfter)
      ) {
        return { name, end: startIdx + 1 + name.length };
      }
    }
  }
  return null;
};

const mentionStyleSx = {
  // Red text + underline, no extra weight. Red has enough contrast against
  // both the green own-bubble and the white incoming-bubble to stay legible.
  color: 'error.main',
  textDecoration: 'underline',
  textUnderlineOffset: '2px',
  '& a': { color: 'inherit' },
};

/**
 * Split text into [plain, mention, plain, mention, ...] segments. Plain
 * segments still go through markdown + redTag rendering; mention segments
 * are rendered with the mention style and bypass markdown (the `@` would
 * otherwise be misread).
 *
 * Each plain segment's wrapper forces its inner `<p>` from ReactMarkdown to
 * `display: inline` — otherwise splitting a single line into multiple
 * fragments produces visible line breaks where the mention sits.
 */
const inlinePSx = { '& p': { margin: 0, display: 'inline' } };

const renderTextWithMentions = (text: string, names: string[] | undefined): React.ReactNode => {
  if (!names || names.length === 0) {
    return renderMarkdownWithRedTags(text);
  }

  const nodes: React.ReactNode[] = [];
  const fences = findCodeFences(text);
  let cursor = 0;
  let i = 0;
  while (i < text.length) {
    const fence = fences.find(({ start, end }) => i >= start && i < end);
    if (fence) {
      i = fence.end;
      continue;
    }
    if (text[i] === '@') {
      const hit = findMentionAt(text, i, names);
      if (hit) {
        if (i > cursor) {
          const before = text.slice(cursor, i);
          nodes.push(
            <BoxAny key={`pre-${cursor}`} component="span" sx={inlinePSx}>
              {renderMarkdownWithRedTags(before)}
            </BoxAny>
          );
        }
        nodes.push(
          <BoxAny key={`men-${i}`} component="span" sx={mentionStyleSx}>
            @{hit.name}
          </BoxAny>
        );
        cursor = hit.end;
        i = hit.end;
        continue;
      }
    }
    i += 1;
  }
  if (cursor < text.length) {
    const tail = text.slice(cursor);
    nodes.push(
      <BoxAny key={`tail-${cursor}`} component="span" sx={inlinePSx}>
        {renderMarkdownWithRedTags(tail)}
      </BoxAny>
    );
  }
  return nodes;
};

export const ChatMessageContent: React.FC<{
  text: string;
  mentionableNames?: string[];
  compact?: boolean;
  dense?: boolean;
}> = ({ text, mentionableNames, compact = false, dense = false }) => {
  const isMd = hasMarkdownSyntax(text);
  const hasMention = mentionableNames && mentionableNames.length > 0 && text.includes('@');
  return (
    <BoxAny sx={{
      ...(isMd ? markdownSx : plainTextSx),
      ...(dense ? denseContentSx : {}),
      ...(compact ? compactContentSx : {}),
    }}>
      {hasMention
        ? renderTextWithMentions(text, mentionableNames)
        : renderMarkdownWithRedTags(text)}
    </BoxAny>
  );
};

interface MessageBubbleProps {
  message: Message;
  isOwn: boolean;
  showAvatar: boolean;
  layout?: 'chat' | 'history';
  timeSeparator?: string | null;
  imageGallery?: string[];
  imageIndex?: number;
  imageGroups?: Array<{ sourceUrl: string; messageId: string; canEdit: boolean }>;
  imageGroupIndex?: number;
  mediaReferenceNumber?: number;
  /** Display names of chat participants — used to highlight `@Name` mentions in text. */
  mentionableNames?: string[];
  onGenerateFromText?: (selectedText: string) => Promise<void>;
}

export const MessageBubble: React.FC<MessageBubbleProps> = React.memo(({
  message,
  isOwn,
  showAvatar,
  layout = 'chat',
  timeSeparator,
  imageGallery,
  imageIndex,
  imageGroups,
  imageGroupIndex,
  mediaReferenceNumber,
  mentionableNames,
  onGenerateFromText,
}) => {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
  const isHoverCapable = useMediaQuery('(hover: hover) and (pointer: fine)');
  const { t } = useLanguage();
  const { formatTime: formatTimeWithZone } = useSettings();
  const isHistoryLayout = layout === 'history';
  const isAgent = message.senderId === 'user_ai_wa';
  const isDraft = message.id.startsWith('draft_');
  const [displayText, setDisplayText] = useState(message.text || '');
  const [isLightboxOpen, setIsLightboxOpen] = useState(false);
  const animRef = useRef<number | null>(null);
  const lastTextRef = useRef(message.text || '');

  const rawText = isHistoryLayout || isOwn || isAgent || isDraft ? message.text || '' : displayText;
  const renderText = rawText;

  useEffect(() => {
    const fullText = message.text || '';

    if (isHistoryLayout || isOwn || isAgent || isDraft || message.messageType !== 'text') {
      setDisplayText(fullText);
      lastTextRef.current = fullText;
      if (animRef.current) {
        window.clearInterval(animRef.current);
        animRef.current = null;
      }
      return;
    }

    if (fullText === lastTextRef.current) {
      return;
    }

    lastTextRef.current = fullText;
    let index = 0;
    setDisplayText('');

    if (animRef.current) {
      window.clearInterval(animRef.current);
    }

    animRef.current = window.setInterval(() => {
      index = Math.min(fullText.length, index + 2);
      setDisplayText(fullText.slice(0, index));
      if (index >= fullText.length && animRef.current) {
        window.clearInterval(animRef.current);
        animRef.current = null;
      }
    }, 15);

    return () => {
      if (animRef.current) {
        window.clearInterval(animRef.current);
        animRef.current = null;
      }
    };
  }, [isHistoryLayout, isOwn, isAgent, isDraft, message.id, message.messageType, message.text]);
  const formatTime = (timestamp: string) => formatTimeWithZone(timestamp, {
    hour: '2-digit',
    minute: '2-digit',
  });

  const imageUrl =
    message.mediaUrl ||
    message.thumbnailUrl ||
    (message as any)?.content?.mediaUrl ||
    (message as any)?.content?.thumbnailUrl ||
    '';
  const displayedImageUrl = withChatImageCacheBust(imageUrl);
  const canEditImage = typeof imageGroupIndex === 'number'
    && imageGroups?.[imageGroupIndex]?.canEdit === true;

  if (message.messageType === 'system' || message.senderId === '__system__') {
    const isMultiline = (message.text || '').includes('\n');

    return (
      <Typography
        variant="caption"
        sx={{
          display: 'block',
          textAlign: isMultiline ? 'left' : 'center',
          color: 'text.secondary',
          fontSize: '0.72rem',
          py: 1,
          mx: 'auto',
          maxWidth: isMultiline ? '76%' : '100%',
          opacity: 0.7,
          whiteSpace: 'pre-line',
        }}
      >
        {message.text}
      </Typography>
    );
  }

  return (
    <>
      {timeSeparator && (
        <Typography
          variant="caption"
          sx={{
            display: 'block',
            textAlign: 'center',
            // WeChat style: plain light-grey text, no chip.
            color: '#a8a8a8',
            fontSize: isHistoryLayout ? '0.61875rem' : '0.6875rem',
            lineHeight: 1.4,
            mb: 0.75,
            mx: 'auto',
            width: 'fit-content',
          }}
        >
          {timeSeparator}
        </Typography>
      )}
      <BoxAny
        sx={{
          display: 'flex',
          flexDirection: isHistoryLayout ? 'column' : (isOwn ? 'row-reverse' : 'row'),
          justifyContent: isHistoryLayout ? 'flex-start' : (isOwn ? 'flex-end' : 'flex-start'),
          alignItems: 'flex-start', // Adjusted alignment to top-align the avatar
          gap: isHistoryLayout ? 0 : 0.25,
          // Same sender: 6px. New sender: extra top space to clear the name
          // hanging under the previous sender's avatar.
          mt: showAvatar ? (isHistoryLayout ? 1.35 : 2) : 0,
          mb: isHistoryLayout ? 0.675 : 0.75,
          width: '100%',
          mx: 0,
        }}
      >
      {/* Avatar */}
      {isHistoryLayout ? (
        showAvatar && (
          <BoxAny sx={{
            width: '100%', minWidth: 0, mb: 0.45,
            display: 'flex', alignItems: 'center', gap: 0.675,
            justifyContent: isOwn ? 'flex-end' : 'flex-start',
          }}>
            <UserAvatar
              src={message.senderAvatar || (message.senderAvatarSourceId ? `/api/avatar/image/${message.senderAvatarSourceId}` : '')}
              gender={message.senderGender}
              fallbackText={message.senderName}
              variant="rounded"
              previewMode={isHoverCapable ? 'hover' : 'tap'}
              closePreviewOnClick
              sx={{ width: 20, height: 20, borderRadius: 0.675, flexShrink: 0 }}
            />
            <Typography variant="caption" color="text.secondary" noWrap sx={{ minWidth: 0, fontSize: '0.61875rem', fontWeight: 600 }}>
              {isAgent ? t('Wa') : message.senderName}
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ fontSize: '0.5625rem', opacity: 0.72, flexShrink: 0 }}>
              {formatTime(message.timestamp)}
            </Typography>
          </BoxAny>
        )
      ) : (
        // The name hangs below the avatar without adding to the row height, so a
        // follow-up message from the same sender sits close to the first one.
        <BoxAny sx={{ width: 48, height: 0, flexShrink: 0, position: 'relative', display: 'flex', justifyContent: 'center', alignItems: 'flex-start' }}>
          {showAvatar && (
            <UserAvatar
              src={message.senderAvatar || (message.senderAvatarSourceId ? `/api/avatar/image/${message.senderAvatarSourceId}` : '')}
              gender={message.senderGender}
              fallbackText={message.senderName}
              variant="rounded"
              previewMode={isHoverCapable ? 'hover' : 'tap'}
              closePreviewOnClick
              sx={{ width: 40, height: 40, mx: 'auto', borderRadius: 1 }}
            />
          )}
          {showAvatar && (
            <Typography
              variant="caption"
              color="text.secondary"
              noWrap
              sx={{ position: 'absolute', top: 40, left: 0, right: 0, mt: 0.375, px: 0.25, textAlign: 'center', fontSize: '0.625rem', lineHeight: 1.4 }}
            >
              {isAgent ? t('Wa') : message.senderName}
            </Typography>
          )}
        </BoxAny>
      )}

      {/* Message Bubble */}
      <Paper
        elevation={0}
        sx={{
          maxWidth: isHistoryLayout ? '100%' : { xs: '78%', sm: '72%' },
          minWidth: 0,
          width: 'fit-content',
          alignSelf: isHistoryLayout ? (isOwn ? 'flex-end' : 'flex-start') : undefined,
          px: message.messageType === 'image' ? 0 : (isHistoryLayout ? 1.35 : 1.5),
          py: message.messageType === 'image' ? 0 : (isHistoryLayout ? '6px' : '7px'),
          position: 'relative',
            overflow: message.messageType === 'image' ? 'hidden' : 'visible',
          bgcolor: message.messageType === 'image'
            ? 'transparent'
            : (isOwn ? '#95ec69' : (isHistoryLayout ? 'action.selected' : 'background.paper')),
          color: isOwn ? 'rgba(0, 0, 0, 0.87)' : 'text.primary',
          borderRadius: '4px',
          ml: isHistoryLayout ? 0 : (isOwn ? 'auto' : 0),
          // WeChat style: flat bubbles, no outline or shadow.
          border: 'none',
          boxShadow: 'none',
          // Only the first bubble of a sender group points at the avatar.
          ...(!isHistoryLayout && message.messageType !== 'image' && showAvatar ? {
            '&::before': {
              content: '""',
              position: 'absolute',
              top: '12px',
              width: 0,
              height: 0,
              borderStyle: 'solid',
              ...(isOwn ? {
                right: '-5px',
                borderWidth: '5px 0 5px 5px',
                borderColor: 'transparent transparent transparent #95ec69',
              } : {
                left: '-5px',
                borderWidth: '5px 5px 5px 0',
                borderColor: `transparent ${theme.palette.background.paper} transparent transparent`,
              }),
            },
          } : {}),
        }}
      >
        {/* Message content */}
        {message.isDeleted ? (
          <Typography
            variant="body2"
            sx={{ fontStyle: 'italic', opacity: 0.7 }}
          >
            {t('chat.message.deleted')}
          </Typography>
        ) : message.messageType === 'text' ? (
          onGenerateFromText ? (
            <SelectedTextMenu onGenerate={onGenerateFromText}>
              <ChatMessageContent text={renderText} mentionableNames={mentionableNames} dense={isHistoryLayout} />
            </SelectedTextMenu>
          ) : (
            <ChatMessageContent text={renderText} mentionableNames={mentionableNames} dense={isHistoryLayout} />
          )
        ) : message.messageType === 'image' ? (
          <BoxAny sx={{ position: 'relative', display: 'inline-flex' }}>
          <ImageHoverPreview
            src={displayedImageUrl}
            alt={t('chat.message.image')}
            openOnHover
            openOnClick
            openOnTap
            openOnLongPress={false}
            onPreviewAction={canEditImage ? () => setIsLightboxOpen(true) : undefined}
            previewActionLabel={t('image.editAction')}
          >
            {(previewProps) => (
              <BoxAny
                {...previewProps}
                component="img"
                src={displayedImageUrl}
                alt={t('chat.message.image')}
                tabIndex={0}
                onContextMenu={(event: React.MouseEvent<HTMLElement>) => {
                  event.preventDefault();
                }}
                sx={{
                  maxWidth: '100%',
                  maxHeight: isHistoryLayout ? 270 : 300,
                  borderRadius: '4px',
                  WebkitTouchCallout: 'none',
                  WebkitUserSelect: 'none',
                  userSelect: 'none',
                }}
              />
            )}
          </ImageHoverPreview>
          <MediaReferenceBadge number={mediaReferenceNumber} />
          </BoxAny>
        ) : message.messageType === 'video' ? (
          <BoxAny
            component="video"
            src={message.mediaUrl}
            controls
            sx={{ maxWidth: '100%', maxHeight: isHistoryLayout ? 270 : 300, borderRadius: 0 }}
          />
        ) : message.messageType === 'voice' ? (
          <VoiceMessageBubble
            url={message.mediaUrl || ''}
            duration={message.duration}
            align={isOwn ? 'right' : 'left'}
            isMobile={isMobile}
          />
        ) : message.messageType === 'file' ? (
          <Typography variant="body2">
            <a href={message.mediaUrl} target="_blank" rel="noreferrer">
              {message.fileName || t('chat.message.download')}
            </a>
          </Typography>
        ) : (
          <Typography variant="body2">[{message.messageType}]</Typography>
        )}

        {/* Read status */}
        {isOwn && !isAgent && !isDraft && message.readBy.length === 0 && (
          // Absolutely positioned so the bubble doesn't resize when the dot disappears.
          <BoxAny
            sx={{
              position: 'absolute',
              bottom: 4,
              display: 'flex',
              ...(message.messageType === 'image' ? { right: 4 } : { left: -14 }),
            }}
          >
            <FiberManualRecordIcon
              sx={{ fontSize: 10, color: 'error.main', display: 'block' }}
              titleAccess={t('chat.message.unread')}
            />
          </BoxAny>
        )}
      </Paper>
    </BoxAny>
        {message.messageType === 'image' && imageUrl ? (
          <ImageLightbox
            images={imageGallery && imageGallery.length > 0 ? imageGallery : [imageUrl]}
            initialIndex={
              imageGallery && imageGallery.length > 0 && typeof imageIndex === 'number'
                ? Math.min(Math.max(imageIndex, 0), imageGallery.length - 1)
                : 0
            }
            groups={imageGroups}
            initialGroupIndex={typeof imageGroupIndex === 'number' ? imageGroupIndex : undefined}
            open={isLightboxOpen}
            onClose={() => setIsLightboxOpen(false)}
          />
        ) : null}
    </>
  );
});
