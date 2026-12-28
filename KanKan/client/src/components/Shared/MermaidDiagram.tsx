import React, { useEffect, useState } from 'react';
import type { Components } from 'react-markdown';
import { ImageHoverPreview } from './ImageHoverPreview';

interface DiagramImage {
  src: string;
  width?: number;
  height?: number;
}

const MAX_CACHED_DIAGRAMS = 50;
const diagramCache = new Map<string, DiagramImage>();
let mermaidLoader: Promise<typeof import('mermaid')['default']> | undefined;
let nextDiagramId = 0;

const loadMermaid = () => {
  mermaidLoader ??= import('mermaid')
    .then(({ default: mermaid }) => {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        suppressErrorRendering: true,
        theme: 'default',
        // HTML labels need <foreignObject>, which is unreliable inside an <img>.
        htmlLabels: false,
        flowchart: { htmlLabels: false },
        // Settings a diagram's own %%{init}%% block may not change.
        secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'maxEdges', 'suppressErrorRendering', 'themeCSS', 'htmlLabels', 'flowchart'],
      });
      return mermaid;
    })
    .catch((error) => {
      mermaidLoader = undefined;
      throw error;
    });
  return mermaidLoader;
};

const renderDiagram = async (code: string): Promise<DiagramImage> => {
  const mermaid = await loadMermaid();
  // Mermaid measures text in the page, so it needs a laid-out but invisible element.
  const container = document.createElement('div');
  container.style.cssText = 'position:fixed;left:-10000px;top:0;width:1000px;visibility:hidden;';
  document.body.append(container);
  try {
    const { svg } = await mermaid.render(`chat-diagram-${++nextDiagramId}`, code, container);
    const root = new DOMParser().parseFromString(svg, 'text/html').querySelector('svg');
    if (!root) throw new Error('Mermaid returned no diagram');

    const [, , width, height] = (root.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
    const size = width > 0 && height > 0 ? { width: Math.ceil(width), height: Math.ceil(height) } : {};
    if (size.width && size.height) {
      root.setAttribute('width', String(size.width));
      root.setAttribute('height', String(size.height));
    }
    root.style.backgroundColor = '#fff';

    // Chat text is untrusted: an SVG shown through <img> cannot run scripts or load anything.
    const image = {
      src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(root))}`,
      ...size,
    };
    if (diagramCache.size >= MAX_CACHED_DIAGRAMS) {
      diagramCache.delete(diagramCache.keys().next().value as string);
    }
    diagramCache.set(code, image);
    return image;
  } finally {
    container.remove();
  }
};

/** Shows `fallback` (the diagram's source) until the diagram is drawn, or for good if it is invalid. */
const MermaidDiagram: React.FC<{ code: string; fallback: React.ReactElement }> = ({ code, fallback }) => {
  const [drawn, setDrawn] = useState<{ code: string; image: DiagramImage } | null>(null);
  const image = diagramCache.get(code) ?? (drawn?.code === code ? drawn.image : undefined);

  useEffect(() => {
    if (diagramCache.has(code)) return;
    let cancelled = false;
    renderDiagram(code)
      .then((result) => {
        if (!cancelled) setDrawn({ code, image: result });
      })
      .catch((error) => console.warn('Could not draw the Mermaid diagram:', error));
    return () => {
      cancelled = true;
    };
  }, [code]);

  if (!image) return fallback;

  return (
    <ImageHoverPreview src={image.src} alt="Mermaid diagram" openOnHover={false} openOnClick openOnTap openOnLongPress={false}>
      {(previewProps) => (
        <img
          {...previewProps}
          src={image.src}
          width={image.width}
          height={image.height}
          alt="Mermaid diagram"
          data-mermaid-diagram
          tabIndex={0}
          style={{ display: 'block', maxWidth: '100%', height: 'auto', margin: '8px 0', borderRadius: 4, cursor: 'zoom-in' }}
        />
      )}
    </ImageHoverPreview>
  );
};

/**
 * Remark plugin: marks ```mermaid blocks whose closing fence has arrived, so a reply that is still
 * streaming keeps showing the source instead of failing on half a diagram.
 */
export const remarkMermaid = () => (tree: any, file: any) => {
  const source = String(file);
  const walk = (node: any) => {
    if (node.type === 'code' && node.lang?.toLowerCase() === 'mermaid') {
      const lines = source.slice(node.position?.start.offset, node.position?.end.offset).split('\n');
      if (lines.length > 1 && /^[\s>]*(`{3,}|~{3,})\s*$/.test(lines[lines.length - 1])) {
        node.data = { ...node.data, hProperties: { ...node.data?.hProperties, dataMermaid: 'complete' } };
      }
    }
    node.children?.forEach(walk);
  };
  walk(tree);
};

/** `components` for ReactMarkdown; use together with `remarkMermaid`. */
export const mermaidComponents: Components = {
  pre: ({ node, ...props }) => {
    const code = node?.children[0];
    const source = <pre {...props} />;
    if (code?.type !== 'element' || code.properties.dataMermaid !== 'complete') return source;
    const text = code.children.map((child) => (child.type === 'text' ? child.value : '')).join('');
    return <MermaidDiagram code={text} fallback={source} />;
  },
};
