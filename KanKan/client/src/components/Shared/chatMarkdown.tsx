import type { ReactElement } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { mermaidComponents, remarkMermaid } from './MermaidDiagram';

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

const MAX_PARSED = 400;
const parsed = new Map<string, ReactElement>();
let lastAdded = '';

/**
 * Parses chat Markdown and math once per text. The normal chat and the rooms replace each other on
 * screen, so without this every switch would parse all loaded messages again.
 */
export const renderChatMarkdown = (source: string): ReactElement => {
  let element = parsed.get(source);
  if (element) {
    // Keep recently used texts at the end; the oldest are dropped first.
    parsed.delete(source);
  } else {
    // Called as a function because it has no hooks and its result, not the component, is what is reused.
    element = ReactMarkdown({ children: source, remarkPlugins, rehypePlugins, components: mermaidComponents });
    // A streaming reply grows from its previous text, which will not be shown again.
    if (lastAdded && source.startsWith(lastAdded)) parsed.delete(lastAdded);
    lastAdded = source;
    if (parsed.size >= MAX_PARSED) parsed.delete(parsed.keys().next().value as string);
  }
  parsed.set(source, element);
  return element;
};