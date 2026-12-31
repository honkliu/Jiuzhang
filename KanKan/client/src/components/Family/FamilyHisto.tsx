import {
  useRef, useEffect, useLayoutEffect, useImperativeHandle, forwardRef, useCallback, useMemo, useState,
} from 'react';
import * as d3 from 'd3';
import type { FamilyNode, FamilyTreeDto } from '@/services/family.service';

// ─── Layout constants (Right.md §2) ───
const NODE_GAP = 26;
/** Extra space after a group of siblings, so that families read as groups. */
const FAMILY_GAP = 14;
const STUB_LEN = 20;
const BOX_Y_OFFSET = 0;
const NAME_SIZE = 18;
const SPOUSE_SIZE = 13;
const TAG_SIZE = 11;
/** Width of a spouse's name, or of the lineage tag, beside the person's name. */
const SIDE_COLUMN = 17;
const BOX_PADDING_Y = 12;
const BOX_RADIUS = 6;
/** Space from the middle of a name to the side of its box. */
const NAME_SIDE = 17;
/** Smallest space between two generations' boxes, for the links and the expand arrow. */
const MIN_LEVEL_GAP = 56;
/** Space above and below the generations, for the strip's arrows. */
const ARROW_MARGIN = 24;
const GEN_STRIP_W = 34;
const NODE_STEP_MS = 10;
const CLEAR_SUPPRESS_MS = 1500;
const NODE_BORDER_WIDTH = 1;
const LINK_WIDTH = 1;
const FONT = '"Noto Sans SC", "PingFang SC", "Source Han Sans SC", "Microsoft YaHei", sans-serif';

// ─── Colors (Right.md §13) ───
const C = {
  link: '#94a3b8',
  highlight: 'rgb(42,175,71)',
  male: { fill: '#f3f8ff', border: '#a9c8ee' },
  female: { fill: '#fff5f9', border: '#efb6cf' },
  nameText: '#1e293b',
  spouseText: '#64748b',
  stub: '#64748b',
  tag: '#b45309',
  strip: '#f8fafc',
  stripBand: '#eef2f6',
  band: 'rgba(100,116,139,0.05)',
};

function genderColors(node: FamilyNode) {
  return node.gender === 'female' ? C.female : C.male;
}

function canonicalIdFromNode(node: Pick<FamilyNode, 'id' | 'canonicalPersonId'>): string {
  return node.canonicalPersonId ?? node.id.split('@@')[0] ?? node.id;
}

function canonicalIdFromValue(id: string): string {
  return id.split('@@')[0] ?? id;
}

function matchesNodeIdentity(node: Pick<FamilyNode, 'id' | 'canonicalPersonId'>, targetId: string): boolean {
  return node.id === targetId || canonicalIdFromNode(node) === targetId;
}

function findNodeById(root: FamilyNode, id: string): FamilyNode | null {
  if (root.id === id) return root;
  for (const child of root.children) {
    const found = findNodeById(child, id);
    if (found) return found;
  }
  return null;
}

// ─── Internal tree node used for layout ───
interface LayoutNode {
  id: string;
  data: FamilyNode;
  depth: number;         // relative depth within visible window (0-based)
  absDepth: number;      // absolute depth in the full tree
  children: LayoutNode[];
  _x: number;
  _y: number;
  hasHiddenChildren: boolean;
  parentId: string | null;
  // total siblings in data (not just visible)
  totalSiblingsInData: number;
  visibleSiblingCount: number;
  // for stub lines: who is eldest (rightmost)
  isEldestSibling: boolean;
}

export interface FamilyHistoHandle {
  centerOnPerson: (personId: string) => void;
  setPendingHighlight: (personId: string) => void;
  highlightPerson: (personId: string) => void;
  setShiftDirection: (dir: number) => void;
  /** Back to 100%, staying with the given person if they are in view, or else with the rightmost person in view. */
  resetZoom: (personId: string | null) => void;
}

interface Props {
  root: FamilyNode;
  tree: FamilyTreeDto | null;
  visibleStartDepth: number;
  maxVisibleDepth: number;
  canShiftUp: boolean;
  canShiftDown: boolean;
  onNodeClick: (node: FamilyNode) => void;
  onExpandDepth: (personId: string) => void;
  onClearSelection: () => void;
  onShiftUp: () => void;
  onShiftDown: () => void;
  /** 1 is the size at which the generations fill the frame. */
  onZoomChange: (zoom: number) => void;
}

// ─── Helpers ───

/** Build a flat depth map for the full tree */
function buildDepthMap(root: FamilyNode): Map<string, number> {
  const m = new Map<string, number>();
  function walk(n: FamilyNode, d: number) {
    m.set(n.id, d);
    n.children.forEach(c => walk(c, d + 1));
  }
  walk(root, 0);
  return m;
}

/** Build visible tree (Right.md §3.3) */
function buildVisibleTree(
  root: FamilyNode,
  fullRoot: FamilyNode,
  startDepth: number,
  maxVisible: number,
): LayoutNode[] {
  const depthMap = buildDepthMap(fullRoot);
  const endDepth = startDepth + maxVisible - 1;

  // Collect nodes from full tree whose absolute depth is in [startDepth, endDepth]
  function extract(node: FamilyNode): LayoutNode | null {
    const absD = depthMap.get(node.id) ?? 0;
    if (absD > endDepth) return null;
    if (absD < startDepth) {
      // Recurse into children to find nodes at startDepth
      const childResults: LayoutNode[] = [];
      for (const child of node.children) {
        const result = extract(child);
        if (result) childResults.push(result);
      }
      // Return children directly (they become top-level nodes at startDepth)
      return childResults.length === 1 ? childResults[0] : null;
    }

    // absD is within visible range
    const relativeDepth = absD - startDepth;
    const childNodes: LayoutNode[] = [];
    if (absD < endDepth) {
      for (const child of node.children) {
        const result = extract(child);
        if (result) childNodes.push(result);
      }
    }

    const hasHidden = absD === endDepth && node.children.length > 0;
    const parentRel = node.parentRels.length > 0 ? node.parentRels[0].fromId : null;

    return {
      id: node.id,
      data: node,
      depth: relativeDepth,
      absDepth: absD,
      children: childNodes,
      _x: 0,
      _y: 0,
      hasHiddenChildren: hasHidden,
      parentId: parentRel,
      totalSiblingsInData: 1,
      visibleSiblingCount: 1,
      isEldestSibling: false,
    };
  }

  // Gather top-level nodes at startDepth
  function gatherAtStart(node: FamilyNode): LayoutNode[] {
    const absD = depthMap.get(node.id) ?? 0;
    if (absD === startDepth) {
      const r = extract(node);
      return r ? [r] : [];
    }
    if (absD < startDepth) {
      const results: LayoutNode[] = [];
      for (const child of node.children) {
        results.push(...gatherAtStart(child));
      }
      return results;
    }
    return [];
  }

  const topNodes = gatherAtStart(root);

  // For top-level nodes, we need to figure out their siblings in data
  // They share the same parent
  for (const tn of topNodes) {
    // Find this person's parent in the full tree to know total siblings
    const parentInFullTree = findParent(root, tn.id);
    const totalSibsInData = parentInFullTree ? parentInFullTree.children.length : 1;
    tn.totalSiblingsInData = totalSibsInData;
    tn.visibleSiblingCount = topNodes.filter(
      t => findParent(root, t.id)?.id === findParent(root, tn.id)?.id
    ).length;
    tn.isEldestSibling = false; // will set below
  }

  // Group top-level nodes by parent and set eldest
  const parentGroups = new Map<string, LayoutNode[]>();
  for (const tn of topNodes) {
    const p = findParent(root, tn.id);
    const key = p?.id ?? '__none__';
    if (!parentGroups.has(key)) parentGroups.set(key, []);
    parentGroups.get(key)!.push(tn);
  }
  for (const group of parentGroups.values()) {
    for (let i = 0; i < group.length; i++) {
      group[i].isEldestSibling = i === group.length - 1;
      group[i].visibleSiblingCount = group.length;
    }
  }

  // Recurse for children
  function setChildMeta(n: LayoutNode) {
    if (n.children.length > 0) {
      for (let i = 0; i < n.children.length; i++) {
        n.children[i].totalSiblingsInData = n.data.children.length;
        n.children[i].visibleSiblingCount = n.children.length;
        n.children[i].isEldestSibling = i === n.children.length - 1;
      }
      for (const c of n.children) setChildMeta(c);
    }
  }
  for (const tn of topNodes) setChildMeta(tn);

  return topNodes;
}

function findParent(root: FamilyNode, childId: string): FamilyNode | null {
  if (root.children.some(c => c.id === childId)) return root;
  for (const c of root.children) {
    const r = findParent(c, childId);
    if (r) return r;
  }
  return null;
}

/** Layout subtree (Right.md §3.2): bottom-up, parent aligns with rightmost child */
function layoutSubtree(node: LayoutNode, leftEdge: number, levelH: number): number {
  node._y = node.depth * levelH;
  const { left, right } = boxSides(node.data);
  if (node.children.length === 0) {
    node._x = leftEdge + left;
    return left + right + NODE_GAP;
  }

  let cursor = leftEdge;
  for (const child of node.children) {
    cursor += layoutSubtree(child, cursor, levelH);
  }

  // Parent aligns with rightmost (eldest) child
  const rightmostChild = node.children[node.children.length - 1];
  node._x = rightmostChild._x;

  // Several spouses can make the parent's box reach further left than all of its children.
  const overflow = leftEdge - (node._x - left);
  if (overflow > 0) {
    for (const n of flattenLayout([node])) n._x += overflow;
    cursor += overflow;
  }

  return cursor - leftEdge + (node.children.length > 1 ? FAMILY_GAP : 0);
}

/** Flatten all layout nodes */
function flattenLayout(nodes: LayoutNode[]): LayoutNode[] {
  const result: LayoutNode[] = [];
  function walk(n: LayoutNode) {
    result.push(n);
    n.children.forEach(walk);
  }
  nodes.forEach(walk);
  return result;
}

/** Right-align: shift all nodes so rightmost node lands on fullMaxX (Right.md §3.4) */
function alignRight(allNodes: LayoutNode[], fullMaxX: number) {
  if (allNodes.length === 0) return;
  const currentMax = Math.max(...allNodes.map(n => n._x));
  const shift = fullMaxX - currentMax;
  for (const n of allNodes) {
    n._x += shift;
  }
}

function lineageTagText(node: FamilyNode): string {
  const rel = node.parentRels.find(item => item.displayTag?.trim() || item.lineageType?.trim());
  const rawTag = rel?.displayTag?.trim()
    || (rel?.lineageType === 'adoptive' ? '继子' : rel?.lineageType === 'biological' ? '出继' : '');
  return rawTag.split('·')[0]?.trim() ?? '';
}

/** How far a box reaches from the middle of the person's name. Spouses stand to the left, as in a printed genealogy. */
function boxSides(node: FamilyNode): { left: number; right: number } {
  const columns = node.spouses.length + (lineageTagText(node) ? 1 : 0);
  return { left: columns > 0 ? NAME_SIZE / 2 + columns * SIDE_COLUMN + 6 : NAME_SIDE, right: NAME_SIDE };
}

/** Distance between the characters of a vertical name. Two characters stand further apart, closer to the length of three. */
function characterStep(length: number, size: number): number {
  return size * (length === 2 ? 1.6 : 1.15);
}

function verticalTextHeight(value: string, size: number): number {
  const length = [...value].length;
  return length > 0 ? size + (length - 1) * characterStep(length, size) : 0;
}

interface Geometry {
  /** Every box is as tall as the tree's longest name needs. */
  boxH: number;
  levelH: number;
  /** Scale at which the generations fit the frame. Below 1 only when the frame is too short for them. */
  fitK: number;
  topY: number;
}

/** The generations share the frame's height equally. */
function computeGeometry(root: FamilyNode, maxVisible: number, frameHeight: number): Geometry {
  let textH = 0;
  function measure(node: FamilyNode) {
    textH = Math.max(
      textH,
      verticalTextHeight(node.name, NAME_SIZE),
      verticalTextHeight(lineageTagText(node), TAG_SIZE),
      ...node.spouses.map(spouse => verticalTextHeight(spouse.name, SPOUSE_SIZE)),
    );
    node.children.forEach(measure);
  }
  measure(root);

  const boxH = Math.ceil(textH + BOX_PADDING_Y * 2);
  const minHeight = ARROW_MARGIN * 2 + maxVisible * (boxH + MIN_LEVEL_GAP);
  const fitK = Math.min(1, frameHeight / minHeight);
  const levelH = (frameHeight / fitK - ARROW_MARGIN * 2) / maxVisible;
  return { boxH, levelH, fitK, topY: (ARROW_MARGIN + (levelH - boxH) / 2) * fitK };
}

/** Build link path: vertical from parent bottom → horizontal → vertical to child top (Right.md §12.2) */
function linkPath(
  parentX: number, parentY: number, parentH: number,
  childX: number, childY: number,
): string {
  const parentBottom = parentY + BOX_Y_OFFSET + parentH;
  const childTop = childY + BOX_Y_OFFSET;
  const midY = (parentBottom + childTop) / 2;
  return `M${parentX},${parentBottom} V${midY} H${childX} V${childTop}`;
}

// ─── Component ───

export const FamilyHisto = forwardRef<FamilyHistoHandle, Props>((props, ref) => {
  const {
    root, tree, visibleStartDepth, maxVisibleDepth,
    canShiftUp, canShiftDown,
    onNodeClick, onExpandDepth,
    onClearSelection, onShiftUp, onShiftDown, onZoomChange,
  } = props;

  const containerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const zoomRef = useRef<d3.ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const lastTransformRef = useRef<d3.ZoomTransform>(d3.zoomIdentity);
  const animatingRef = useRef(false);
  const pendingHighlightRef = useRef<string | null>(null);
  const highlightSetRef = useRef<Set<string>>(new Set());
  const shiftDirRef = useRef<number>(0);
  const prevPosRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const maxDepthRef = useRef(0);
  const fullMaxXRef = useRef(0);
  const animTimersRef = useRef<number[]>([]);
  // Persist layout data across re-renders for event handlers
  const allFlatRef = useRef<LayoutNode[]>([]);
  const parentMapRef = useRef<Map<string, string>>(new Map());
  // State-driven highlight: bump version to trigger re-apply via useEffect
  const [highlightVersion, setHighlightVersion] = useState(0);
  const triggerHighlight = useCallback(() => setHighlightVersion(v => v + 1), []);
  // Rendering indicator
  const [rendering, setRendering] = useState(false);
  /** The rightmost person in view in the deepest generation that has anyone in view. */
  const rightmostVisibleRef = useRef<{ id: string; depth: number } | null>(null);
  const [frameHeight, setFrameHeight] = useState(0);
  const geometry = useMemo(
    () => (frameHeight > 0 ? computeGeometry(root, maxVisibleDepth, frameHeight) : null),
    [root, maxVisibleDepth, frameHeight],
  );
  const geometryRef = useRef<Geometry>({ boxH: 0, levelH: 0, fitK: 1, topY: 0 });
  const drawnGeometryRef = useRef<Geometry | null>(null);
  const drawnTreeRef = useRef<{ root: FamilyNode; startDepth: number } | null>(null);
  if (geometry) geometryRef.current = geometry;

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let retry = 0;
    const measure = () => {
      window.clearTimeout(retry);
      // The running animation has its positions already computed.
      if (animatingRef.current) retry = window.setTimeout(measure, 100);
      else setFrameHeight(container.clientHeight);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => {
      observer.disconnect();
      window.clearTimeout(retry);
    };
  }, []);

  const onClearSelectionRef = useRef(onClearSelection);
  onClearSelectionRef.current = onClearSelection;
  const onNodeClickRef = useRef(onNodeClick);
  onNodeClickRef.current = onNodeClick;
  // Keep latest values accessible from closures
  const visibleStartDepthRef = useRef(visibleStartDepth);
  visibleStartDepthRef.current = visibleStartDepth;
  const canShiftUpRef = useRef(canShiftUp);
  canShiftUpRef.current = canShiftUp;
  const canShiftDownRef = useRef(canShiftDown);
  canShiftDownRef.current = canShiftDown;
  const onShiftUpRef = useRef(onShiftUp);
  onShiftUpRef.current = onShiftUp;
  const onShiftDownRef = useRef(onShiftDown);
  onShiftDownRef.current = onShiftDown;
  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;
  const suppressClearUntilRef = useRef(0);

  const updateRightmostVisible = useCallback((svg: SVGSVGElement, t: d3.ZoomTransform) => {
    const nodes = allFlatRef.current;
    if (nodes.length === 0) return;

    const viewW = svg.clientWidth - GEN_STRIP_W;
    const viewH = svg.clientHeight;
    let best: { id: string; depth: number; right: number } | null = null;

    for (const node of nodes) {
      const sides = boxSides(node.data);
      const left = (node._x - sides.left) * t.k + t.x;
      const right = (node._x + sides.right) * t.k + t.x;
      const top = (node._y + BOX_Y_OFFSET) * t.k + t.y;
      const bottom = (node._y + BOX_Y_OFFSET + geometryRef.current.boxH) * t.k + t.y;
      const visible = right >= 0 && left <= viewW && bottom >= 0 && top <= viewH;
      if (!visible) continue;

      if (!best || node.depth > best.depth || (node.depth === best.depth && right > best.right)) {
        best = { id: node.id, depth: node.depth, right };
      }
    }

    rightmostVisibleRef.current = best;
  }, [root]);

  // ─── Imperative handle (Right.md §11.3) ───
  useImperativeHandle(ref, () => ({
    centerOnPerson(personId: string) {
      suppressClearUntilRef.current = Date.now() + CLEAR_SUPPRESS_MS;
      requestAnimationFrame(() => {
        const svg = svgRef.current;
        if (!svg || !zoomRef.current) return;
        const nodeGroups = d3.select(svg)
          .selectAll<SVGGElement, unknown>('.node')
          .filter(function () {
            const g = d3.select(this);
            return g.attr('data-id') === personId || g.attr('data-canonical-id') === personId;
          })
          .nodes();
        const matchedNode = nodeGroups.find(node => d3.select(node).attr('data-id') === personId) ?? nodeGroups[0];
        if (!matchedNode) return;
        const nodeG = d3.select<SVGGElement, unknown>(matchedNode);
        const nx = parseFloat(nodeG.attr('data-x') ?? '0');
        const svgW = svg.clientWidth;
        const t = lastTransformRef.current;
        const targetX = svgW - GEN_STRIP_W - 30 - nx * t.k;
        const newT = d3.zoomIdentity.translate(targetX, t.y).scale(t.k);
        d3.select(svg)
          .transition()
          .duration(600)
          .call(zoomRef.current!.transform as any, newT);
      });
    },
    setPendingHighlight(personId: string) {
      suppressClearUntilRef.current = Date.now() + CLEAR_SUPPRESS_MS;
      pendingHighlightRef.current = personId;
    },
    highlightPerson(personId: string) {
      suppressClearUntilRef.current = Date.now() + CLEAR_SUPPRESS_MS;
      pendingHighlightRef.current = personId;
      const branch = collectFullBranch(personId);
      highlightSetRef.current = branch;
      applyHighlight(branch);
    },
    setShiftDirection(dir: number) {
      shiftDirRef.current = dir;
    },
    resetZoom(personId: string | null) {
      const svg = svgRef.current;
      const nodes = allFlatRef.current;
      if (!svg || !zoomRef.current || animatingRef.current || nodes.length === 0) return;
      const viewW = svg.clientWidth - GEN_STRIP_W;
      const t = lastTransformRef.current;
      const inView = nodes.filter(node => {
        const x = t.applyX(node._x);
        return x >= 0 && x <= viewW;
      });
      const candidates = inView.length > 0 ? inView : nodes;
      const anchor = candidates.find(node => personId !== null && matchesNodeIdentity(node.data, personId))
        ?? candidates.reduce((best, node) => (node._x > best._x ? node : best));
      const k = geometryRef.current.fitK;
      d3.select(svg).call(
        zoomRef.current.transform as any,
        d3.zoomIdentity.translate(viewW - 30 - anchor._x * k, t.y).scale(k),
      );
    },
  }));

  // ─── Get visible tree + layout ───
  const computeTree = useCallback(() => {
    const topNodes = buildVisibleTree(root, root, visibleStartDepth, maxVisibleDepth);
    // Layout each top-level subtree. Children are ordered left-to-right (youngest left, eldest right).
    let cursor = 0;
    for (const tn of topNodes) {
      const w = layoutSubtree(tn, cursor, geometryRef.current.levelH);
      cursor += w;
    }
    const allFlat = flattenLayout(topNodes);
    const maxX = allFlat.length > 0 ? Math.max(...allFlat.map(n => n._x)) : 0;
    maxDepthRef.current = allFlat.length > 0 ? Math.max(...allFlat.map(n => n.depth)) + 1 : 0;
    return { topNodes, allFlat, maxX };
  }, [root, visibleStartDepth, maxVisibleDepth]);

  // ─── Rebuild the parent link map for visible tree (used to trace ancestors) ───
  const buildParentMap = useCallback((topNodes: LayoutNode[]): Map<string, string> => {
    const m = new Map<string, string>();
    function walk(n: LayoutNode) {
      for (const c of n.children) {
        m.set(c.id, n.id);
        walk(c);
      }
    }
    topNodes.forEach(walk);
    return m;
  }, []);

  // ─── Collect full branch from the ENTIRE data tree (not just visible) ───
  const collectFullBranch = useCallback((nodeId: string): Set<string> => {
    const result = new Set<string>();
    const exactTarget = findNodeById(root, nodeId);

    function addDescendants(n: FamilyNode) {
      result.add(n.id);
      n.children.forEach(addDescendants);
    }

    if (exactTarget) {
      function findExactPath(n: FamilyNode, path: string[]): boolean {
        const nextPath = [...path, n.id];
        if (n.id === nodeId) {
          nextPath.forEach(id => result.add(id));
          addDescendants(n);
          return true;
        }
        return n.children.some(child => findExactPath(child, nextPath));
      }

      findExactPath(root, []);
      return result;
    }

    function collectMatchingBranches(n: FamilyNode, path: string[]) {
      const nextPath = [...path, n.id];
      if (matchesNodeIdentity(n, nodeId) || canonicalIdFromValue(n.id) === nodeId) {
        nextPath.forEach(id => result.add(id));
        addDescendants(n);
      }
      n.children.forEach(child => collectMatchingBranches(child, nextPath));
    }

    collectMatchingBranches(root, []);
    return result;
  }, [root]);

  // ─── Apply highlight (Right.md §10.3) ───
  const applyHighlight = useCallback((hSet: Set<string>) => {
    const svg = svgRef.current;
    if (!svg) return;
    const sel = d3.select(svg);
    const active = hSet.size > 0;

    sel.selectAll<SVGGElement, unknown>('.node').each(function () {
      const g = d3.select(this);
      const id = g.attr('data-id');
      const highlighted = active && hSet.has(id);
      g.interrupt().style('opacity', 1);
      g.select('.node-border').interrupt()
        .attr('stroke', highlighted ? C.highlight : g.attr('data-border'))
        .attr('stroke-width', highlighted ? 2 : NODE_BORDER_WIDTH);
      g.select('.name-text').interrupt()
        .attr('fill', highlighted ? C.highlight : C.nameText)
        .attr('font-weight', highlighted ? 700 : 500);
      g.select('.lineage-tag').interrupt()
        .attr('fill', highlighted ? C.highlight : C.tag)
        .attr('font-weight', highlighted ? 600 : 400);
    });

    sel.selectAll<SVGPathElement, unknown>('.link').each(function () {
      const path = d3.select(this);
      const srcId = path.attr('data-source');
      const tgtId = path.attr('data-target');
      const highlighted = active && hSet.has(srcId) && hSet.has(tgtId);
      path.interrupt()
        .attr('stroke', highlighted ? C.highlight : C.link)
        .attr('stroke-width', highlighted ? 2 : LINK_WIDTH)
        .style('opacity', 1);
      // Siblings share part of their line, so the highlighted one has to be on top.
      if (highlighted) path.raise();
    });
  }, []);

  // ─── Strip rendering (Right.md §5) ───
  const renderStrip = useCallback((
    svg: SVGSVGElement,
    startDepth: number,
    depthCount: number,
    transform: d3.ZoomTransform,
    rootGen: number,
  ) => {
    const svgW = svg.clientWidth;
    const stripG = d3.select(svg).select<SVGGElement>('.strip-group');
    stripG.selectAll('*').remove();

    const stripX = svgW - GEN_STRIP_W;
    stripG.attr('transform', `translate(${stripX}, 0)`);

    const { boxH, levelH } = geometryRef.current;
    const bandG = d3.select(svg).select<SVGGElement>('.band-group');
    bandG.selectAll('*').remove();

    const rowTopByIndex = (i: number) => {
      const parentBottom = (i - 1) * levelH + BOX_Y_OFFSET + boxH;
      const childTop = i * levelH + BOX_Y_OFFSET;
      return (parentBottom + childTop) / 2;
    };

    for (let i = 0; i < depthCount; i++) {
      const genZoneTop = rowTopByIndex(i);
      const genZoneBottom = genZoneTop + levelH;
      const screenTop = genZoneTop * transform.k + transform.y;
      const screenH = (genZoneBottom - genZoneTop) * transform.k;
      const genNum = startDepth + i + rootGen;

      stripG.append('rect')
        .attr('x', 0).attr('y', screenTop)
        .attr('width', GEN_STRIP_W).attr('height', screenH)
        .attr('fill', genNum % 2 === 0 ? C.stripBand : C.strip);

      if (genNum % 2 === 0) {
        bandG.append('rect')
          .attr('x', 0).attr('y', screenTop)
          .attr('width', stripX).attr('height', screenH)
          .attr('fill', C.band);
      }

      // Label
      const label = `第${genNum}世`;
      const textG = stripG.append('text')
        .attr('x', GEN_STRIP_W / 2)
        .attr('y', screenTop + screenH / 2)
        .attr('text-anchor', 'middle')
        .attr('dominant-baseline', 'central')
        .attr('font-size', 13)
        .attr('font-family', FONT)
        .attr('fill', C.stub)
        .style('writing-mode', 'vertical-rl');
      textG.text(label);
    }

    // ▲ button
    if (canShiftUpRef.current) {
      const topY = rowTopByIndex(0) * transform.k + transform.y;
      stripG.append('text')
        .attr('x', GEN_STRIP_W / 2)
        .attr('y', topY - 8)
        .attr('text-anchor', 'middle')
        .attr('font-size', 14)
        .attr('fill', C.stub)
        .attr('cursor', 'pointer')
        .text('▲')
        .on('click', (event: any) => {
          event.stopPropagation();
          if (!animatingRef.current) onShiftUpRef.current();
        });
    }

    // ▼ button
    if (canShiftDownRef.current) {
      const botZoneBottom = rowTopByIndex(depthCount - 1) + levelH;
      const screenBot = botZoneBottom * transform.k + transform.y;
      stripG.append('text')
        .attr('x', GEN_STRIP_W / 2)
        .attr('y', screenBot + 14)
        .attr('text-anchor', 'middle')
        .attr('font-size', 14)
        .attr('fill', C.stub)
        .attr('cursor', 'pointer')
        .text('▼')
        .on('click', (event: any) => {
          event.stopPropagation();
          if (!animatingRef.current) onShiftDownRef.current();
        });
    }
  }, []);

  // ─── Render nodes into SVG (no animation) ───
  const renderNodesImmediate = useCallback((
    svg: SVGSVGElement,
    allFlat: LayoutNode[],
    parentMap: Map<string, string>,
  ) => {
    const treeG = d3.select(svg).select<SVGGElement>('.tree-group');

    // Links (Right.md §12.2) + stub links for L0 nodes (Right.md §12.3)
    const linkData: { srcId: string; tgtId: string; d: string }[] = [];
    for (const node of allFlat) {
      const pId = parentMap.get(node.id);
      if (pId) {
        const parent = allFlat.find(n => n.id === pId);
        if (parent) {
          linkData.push({
            srcId: pId,
            tgtId: node.id,
            d: linkPath(parent._x, parent._y, geometryRef.current.boxH, node._x, node._y),
          });
        }
      }
    }
    // Add L0 stub links (treated identically to regular links)
    linkData.push(...buildStubLinkData(allFlat));

    const links = treeG.selectAll<SVGPathElement, typeof linkData[0]>('.link')
      .data(linkData, d => `${d.srcId}->${d.tgtId}`);
    links.exit().remove();
    links.enter()
      .append('path')
      .attr('class', 'link')
      .attr('fill', 'none')
      .attr('stroke', C.link)
      .attr('stroke-width', LINK_WIDTH)
      .attr('vector-effect', 'non-scaling-stroke')
      .attr('shape-rendering', 'crispEdges')
      .attr('data-source', d => d.srcId)
      .attr('data-target', d => d.tgtId)
      .attr('d', d => d.d);
    links.attr('d', d => d.d);

    renderRootStubs(treeG, allFlat);

    // Nodes (Right.md §12.1)
    const nodesSel = treeG.selectAll<SVGGElement, LayoutNode>('.node')
      .data(allFlat, d => d.id);

    nodesSel.exit().remove();

    const entered = nodesSel.enter()
      .append('g')
      .attr('class', 'node')
      .attr('data-id', d => d.id)
      .attr('data-canonical-id', d => canonicalIdFromNode(d.data))
      .attr('data-x', d => d._x)
      .attr('data-y', d => d._y)
      .attr('transform', d => `translate(${d._x},${d._y})`)
      .style('opacity', 1);

    entered.each(function (d) {
      const g = d3.select(this);
      appendNodeContent(g, d);
    });

    // Update existing
    nodesSel
      .attr('data-canonical-id', d => canonicalIdFromNode(d.data))
      .attr('data-x', d => d._x)
      .attr('data-y', d => d._y)
      .attr('transform', d => `translate(${d._x},${d._y})`);

    // Update expand stubs
    nodesSel.each(function (d) {
      const g = d3.select(this);
      g.selectAll('.expand-stub').remove();
      if (d.hasHiddenChildren) {
        appendExpandStub(g, d);
      }
    });

    // Event handlers — use refs for stable callbacks
    treeG.selectAll<SVGGElement, LayoutNode>('.node')
      .on('click', function (event, d) {
        event.stopPropagation();
        const hSet = collectFullBranch(d.id);
        highlightSetRef.current = hSet;
        applyHighlight(hSet);
        onNodeClickRef.current(d.data);
      })
      .on('contextmenu', event => event.preventDefault())
      .on('mouseenter', function () {
        const g = d3.select(this);
        g.select('.node-border')
          .transition().duration(120)
          .attr('stroke-width', 2);
      })
      .on('mouseleave', function () {
        const g = d3.select(this);
        const id = g.attr('data-id');
        const isHighlighted = highlightSetRef.current.has(id) && highlightSetRef.current.size > 0;
        g.select('.node-border')
          .transition().duration(200)
          .attr('stroke-width', isHighlighted ? 2 : NODE_BORDER_WIDTH);
      });

    // Store positions for next animation
    prevPosRef.current = new Map(allFlat.map(n => [n.id, { x: n._x, y: n._y }]));

  }, [root, visibleStartDepth, collectFullBranch, applyHighlight, onExpandDepth]);

  // ─── Build stub link data for L0 nodes (same format as regular links) ───
  function buildStubLinkData(allFlat: LayoutNode[]): { srcId: string; tgtId: string; d: string }[] {
    if (visibleStartDepthRef.current <= 0) return [];
    const { boxH, levelH } = geometryRef.current;
    const result: { srcId: string; tgtId: string; d: string }[] = [];
    const topRow = allFlat.filter(n => n.depth === 0);

    // Group by parent in full tree
    const parentGroupsMap = new Map<string, LayoutNode[]>();
    for (const n of topRow) {
      const pk = findParent(root, n.id)?.id ?? '__none__';
      if (!parentGroupsMap.has(pk)) parentGroupsMap.set(pk, []);
      parentGroupsMap.get(pk)!.push(n);
    }

    for (const [parentId, group] of parentGroupsMap) {
      if (parentId === '__none__') continue;
      // Eldest (rightmost) sibling — parent junction is at eldest's x
      const eldest = group[group.length - 1];
      const parentRowY = eldest._y - levelH;
      const parentBottom = parentRowY + BOX_Y_OFFSET + boxH;
      const childTop = eldest._y + BOX_Y_OFFSET;
      const siblingY = (parentBottom + childTop) / 2;
      const junctionY = siblingY;

      for (const n of group) {
        let pathD: string;
        if (n.id === eldest.id) {
          // Eldest: straight vertical from box top to junction
          pathD = `M${n._x},${n._y + BOX_Y_OFFSET} V${junctionY - 20}`;
        } else {
          // Non-eldest: vertical up, horizontal to eldest x, vertical up to junction
          pathD = `M${n._x},${n._y + BOX_Y_OFFSET} V${siblingY} H${eldest._x} V${junctionY}`;
        }
        result.push({ srcId: parentId, tgtId: n.id, d: pathD });
      }
    }

    // Extension indicators for hidden siblings
    for (const [, group] of parentGroupsMap) {
      if (group.length >= 1 && group[0].totalSiblingsInData > group.length) {
        const eldest = group[group.length - 1];
        const parentRowY = eldest._y - levelH;
        const parentBottom = parentRowY + BOX_Y_OFFSET + boxH;
        const childTop = eldest._y + BOX_Y_OFFSET;
        const siblingY = (parentBottom + childTop) / 2;
        const leftmost = group[0];
        result.push({
          srcId: '__ext__',
          tgtId: '__ext__',
          d: `M${leftmost._x - 15},${siblingY} H${leftmost._x}`,
        });
      }
    }

    return result;
  }

  // ─── Append node visual content (Right.md §12.1) ───
  function appendNodeContent(g: d3.Selection<SVGGElement, any, any, any>, d: LayoutNode) {
    const { left, right } = boxSides(d.data);
    const h = geometryRef.current.boxH;
    const lineageTag = lineageTagText(d.data);
    const colors = genderColors(d.data);

    g.attr('data-border', colors.border);
    g.append('rect')
      .attr('class', 'node-border')
      .attr('x', -left).attr('y', BOX_Y_OFFSET)
      .attr('width', left + right).attr('height', h)
      .attr('rx', BOX_RADIUS)
      .attr('fill', colors.fill)
      .attr('stroke', colors.border)
      .attr('stroke-width', NODE_BORDER_WIDTH)
      .attr('vector-effect', 'non-scaling-stroke');

    const appendVerticalText = (value: string, x: number, size: number) => {
      const characters = [...value];
      const top = BOX_Y_OFFSET + (h - verticalTextHeight(value, size)) / 2;
      const text = g.append('text')
        .attr('text-anchor', 'middle')
        .attr('font-size', size)
        .attr('font-family', FONT);
      characters.forEach((ch, index) => {
        text.append('tspan')
          .attr('x', x)
          .attr('y', top + size * 0.88 + index * characterStep(characters.length, size))
          .text(ch);
      });
      return text;
    };
    const columnX = (index: number) => -(NAME_SIZE / 2 + (index + 0.5) * SIDE_COLUMN);

    appendVerticalText(d.data.name, 0, NAME_SIZE)
      .attr('class', 'name-text')
      .attr('fill', C.nameText)
      .attr('font-weight', 500);

    d.data.spouses.forEach((spouse, index) => {
      appendVerticalText(spouse.name, columnX(index), SPOUSE_SIZE)
        .attr('fill', C.spouseText);
    });

    if (lineageTag) {
      appendVerticalText(lineageTag, columnX(d.data.spouses.length), TAG_SIZE)
        .attr('class', 'lineage-tag')
        .attr('fill', C.tag);
    }

    // Expand stub
    if (d.hasHiddenChildren) {
      appendExpandStub(g, d);
    }
  }

  function appendExpandStub(g: d3.Selection<SVGGElement, any, any, any>, d: LayoutNode) {
    const boxBottom = BOX_Y_OFFSET + geometryRef.current.boxH;
    g.append('line')
      .attr('class', 'expand-stub')
      .attr('x1', 0).attr('y1', boxBottom)
      .attr('x2', 0).attr('y2', boxBottom + STUB_LEN)
      .attr('stroke', C.link).attr('stroke-width', LINK_WIDTH);
    g.append('text')
      .attr('class', 'expand-stub')
      .attr('x', 0).attr('y', boxBottom + STUB_LEN + 10)
      .attr('text-anchor', 'middle')
      .attr('font-size', 10)
      .attr('fill', C.stub)
      .attr('cursor', 'pointer')
      .text('▼')
      .on('click', (event) => {
        event.stopPropagation();
        onExpandDepth(d.id);
      });
  }

  // ─── Animated reveal (Right.md §4.2, §4.3, §4.4) ───
  const animatedReveal = useCallback((
    svg: SVGSVGElement,
    topNodes: LayoutNode[],
    allFlat: LayoutNode[],
    parentMap: Map<string, string>,
    fullMaxX: number,
    baseRevealIds: Set<string>, // nodes already visible (for shift animations)
  ) => {
    // Cancel pending timers
    animTimersRef.current.forEach(t => clearTimeout(t));
    animTimersRef.current = [];

    animatingRef.current = true;
    setRendering(true);
    const treeG = d3.select(svg).select<SVGGElement>('.tree-group');

    // Sort reveal queue: descending x, tie-break by deeper (larger depth) first
    const revealQueue = allFlat
      .filter(n => !baseRevealIds.has(n.id))
      .sort((a, b) => {
        if (b._x !== a._x) return b._x - a._x;
        return b.depth - a.depth;
      });

    // Compute frames: each frame adds one node and recomputes layout
    interface Frame {
      nodeId: string;
      positions: Map<string, { x: number; y: number }>;
      linkData: { srcId: string; tgtId: string; d: string }[];
    }

    const frames: Frame[] = [];
    const revealedIds = new Set<string>(baseRevealIds);

    for (const rNode of revealQueue) {
      revealedIds.add(rNode.id);

      // Recompute layout with only revealed nodes
      const partialTop = pruneToRevealed(topNodes, revealedIds);
      let cursor = 0;
      for (const tn of partialTop) {
        cursor += layoutSubtree(tn, cursor, geometryRef.current.levelH);
      }
      const partialFlat = flattenLayout(partialTop);
      alignRight(partialFlat, fullMaxX);

      const positions = new Map<string, { x: number; y: number }>();
      for (const n of partialFlat) {
        positions.set(n.id, { x: n._x, y: n._y });
      }

      const frameNodes = allFlat
        .filter(n => positions.has(n.id))
        .map(n => ({
          ...n,
          _x: positions.get(n.id)!.x,
          _y: positions.get(n.id)!.y,
        }));
      const linkData = buildLinkData(frameNodes, parentMap, new Set(positions.keys()));

      frames.push({ nodeId: rNode.id, positions, linkData });
    }

    // Now also render the base state first (nodes in baseRevealIds)
    if (baseRevealIds.size > 0) {
      // Render base state: remove old nodes not in allFlat, position base nodes
      treeG.selectAll('.link').remove();
      treeG.selectAll('.stub-line').remove();

      // Position base nodes
      const basePartial = pruneToRevealed(topNodes, baseRevealIds);
      let cursor = 0;
      for (const tn of basePartial) {
        cursor += layoutSubtree(tn, cursor, geometryRef.current.levelH);
      }
      const baseFlat = flattenLayout(basePartial);
      alignRight(baseFlat, fullMaxX);

      const basePositions = new Map<string, { x: number; y: number }>();
      for (const n of baseFlat) {
        basePositions.set(n.id, { x: n._x, y: n._y });
      }

      // Remove nodes not in base — immediate removal, no fade
      treeG.selectAll<SVGGElement, unknown>('.node').each(function () {
        const id = d3.select(this).attr('data-id');
        if (!baseRevealIds.has(id) && !revealedIds.has(id)) {
          d3.select(this).remove();
        }
      });

      // Update/create base nodes
      for (const n of baseFlat) {
        const existing = treeG.select(`.node[data-id="${n.id}"]`);
        const pos = basePositions.get(n.id)!;
        if (!existing.empty()) {
          existing
            .transition().duration(200)
            .attr('transform', `translate(${pos.x},${pos.y})`)
            .attr('data-canonical-id', canonicalIdFromNode(n.data))
            .attr('data-x', pos.x)
            .attr('data-y', pos.y);
          // Update expand stub
          existing.selectAll('.expand-stub').remove();
          const layoutNode = allFlat.find(f => f.id === n.id);
          if (layoutNode?.hasHiddenChildren) {
            appendExpandStub(existing as any, layoutNode);
          }
        } else {
          // Create new node for base
          const layoutNode = allFlat.find(f => f.id === n.id);
          if (layoutNode) {
            const g = treeG.append('g')
              .attr('class', 'node')
              .attr('data-id', n.id)
              .attr('data-canonical-id', canonicalIdFromNode(layoutNode.data))
              .attr('data-x', pos.x)
              .attr('data-y', pos.y)
              .attr('transform', `translate(${pos.x},${pos.y})`)
              .style('opacity', 1)
              .datum(layoutNode);
            appendNodeContent(g, layoutNode);
          }
        }
      }

      // Render base links
      const baseLinkData = buildLinkData(baseFlat, parentMap, baseRevealIds);
      renderLinkData(treeG, baseLinkData);
    }

    // Execute frames sequentially
    frames.forEach((frame, idx) => {
      const timer = window.setTimeout(() => {
        const { nodeId, positions, linkData } = frame;

        // Move existing nodes to new positions
        treeG.selectAll<SVGGElement, LayoutNode>('.node').each(function () {
          const g = d3.select(this);
          const id = g.attr('data-id');
          const pos = positions.get(id);
          if (pos && id !== nodeId) {
            g.transition().duration(NODE_STEP_MS * 0.8)
              .attr('transform', `translate(${pos.x},${pos.y})`)
              .attr('data-x', pos.x)
              .attr('data-y', pos.y);
          }
        });

        // Add the new node
        const newPos = positions.get(nodeId);
        const layoutNode = allFlat.find(n => n.id === nodeId);
        if (newPos && layoutNode) {
          // Remove expand stub from parent if this is the first child appearing
          const parentNodeId = parentMap.get(nodeId);
          if (parentNodeId) {
            const parentG = treeG.select(`.node[data-id="${parentNodeId}"]`);
            if (!parentG.empty()) {
              parentG.selectAll('.expand-stub').remove();
            }
          }

          const g = treeG.append('g')
            .attr('class', 'node')
            .attr('data-id', nodeId)
            .attr('data-canonical-id', canonicalIdFromNode(layoutNode.data))
            .attr('data-x', newPos.x)
            .attr('data-y', newPos.y)
            .attr('transform', `translate(${newPos.x},${newPos.y})`)
            .style('opacity', 1)
            .datum(layoutNode);
          appendNodeContent(g as any, layoutNode);

          // Add event handlers — use refs for stable callbacks
          g.on('click', function (event) {
              event.stopPropagation();
              const hSet = collectFullBranch(layoutNode.id);
              highlightSetRef.current = hSet;
              applyHighlight(hSet);
              onNodeClickRef.current(layoutNode.data);
            })
            .on('contextmenu', event => event.preventDefault())
            .on('mouseenter', function () {
              d3.select(this).select('.node-border')
                .transition().duration(120)
                .attr('stroke-width', 2);
            })
            .on('mouseleave', function () {
              const isHighlighted = highlightSetRef.current.has(nodeId) && highlightSetRef.current.size > 0;
              d3.select(this).select('.node-border')
                .transition().duration(200)
                .attr('stroke-width', isHighlighted ? 2 : NODE_BORDER_WIDTH);
            });
        }

        renderLinkData(treeG, linkData);

        // Last frame: cleanup
        if (idx === frames.length - 1) {
          animatingRef.current = false;
          setRendering(false);
          prevPosRef.current = new Map(positions);

          renderRootStubs(treeG, allFlat);

          // Restore highlight if pending
          if (pendingHighlightRef.current) {
            const pid = pendingHighlightRef.current;
            highlightSetRef.current = collectFullBranch(pid);
            pendingHighlightRef.current = null;
          }
          // Trigger highlight via state-driven effect (decoupled from animation)
          if (highlightSetRef.current.size > 0) {
            triggerHighlight();
          }

          // Update strip with final transform
          const rootGen = tree?.rootGeneration ?? 1;
          renderStrip(svg, visibleStartDepth, maxDepthRef.current, lastTransformRef.current, rootGen);
        }
      }, (idx + 1) * NODE_STEP_MS);

      animTimersRef.current.push(timer);
    });

    // If no frames (all base), finish immediately
    if (frames.length === 0) {
      animatingRef.current = false;
      setRendering(false);
      renderRootStubs(treeG, allFlat);
      if (pendingHighlightRef.current) {
        const pid = pendingHighlightRef.current;
        highlightSetRef.current = collectFullBranch(pid);
        pendingHighlightRef.current = null;
      }
      if (highlightSetRef.current.size > 0) {
        triggerHighlight();
      }
    }
  }, [tree, visibleStartDepth, collectFullBranch, triggerHighlight, renderStrip, onExpandDepth]);

  /** Prune tree keeping only revealed nodes and their structural ancestors */
  function pruneToRevealed(topNodes: LayoutNode[], revealed: Set<string>): LayoutNode[] {
    function prune(n: LayoutNode): LayoutNode | null {
      // Recursively prune children first
      const keptChildren = n.children.map(prune).filter(Boolean) as LayoutNode[];

      // Keep this node if it's revealed OR has kept descendants (for tree structure)
      if (!revealed.has(n.id) && keptChildren.length === 0) return null;

      return {
        ...n,
        children: keptChildren,
        hasHiddenChildren: n.hasHiddenChildren ||
          (n.data.children.length > 0 && keptChildren.length === 0 && n.children.length > 0),
      };
    }
    return topNodes.map(prune).filter(Boolean) as LayoutNode[];
  }

  function buildLinkData(
    flatNodes: LayoutNode[],
    parentMap: Map<string, string>,
    visibleIds?: Set<string>,
  ): { srcId: string; tgtId: string; d: string }[] {
    const linkData: { srcId: string; tgtId: string; d: string }[] = [];
    const nodeMap = new Map(flatNodes.map(n => [n.id, n]));
    for (const node of flatNodes) {
      if (visibleIds && !visibleIds.has(node.id)) continue;
      const pId = parentMap.get(node.id);
      if (!pId) continue;
      if (visibleIds && !visibleIds.has(pId)) continue;
      const parent = nodeMap.get(pId);
      if (!parent) continue;
      linkData.push({
        srcId: pId,
        tgtId: node.id,
        d: linkPath(parent._x, parent._y, geometryRef.current.boxH, node._x, node._y),
      });
    }

    for (const sl of buildStubLinkData(flatNodes)) {
      if (sl.srcId === '__ext__') {
        linkData.push(sl);
      } else if (!visibleIds || visibleIds.has(sl.tgtId)) {
        linkData.push(sl);
      }
    }

    return linkData;
  }

  function renderRootStubs(
    treeG: d3.Selection<SVGGElement, unknown, null, undefined>,
    flatNodes: LayoutNode[],
    visibleIds?: Set<string>,
  ) {
    if (visibleStartDepthRef.current !== 0) {
      treeG.selectAll('.root-stub-line').remove();
      treeG.selectAll('.root-stub-circle').remove();
      return;
    }

    const topRow = flatNodes.filter(n => n.depth === 0);
    const stubData = topRow
      .filter(n => !visibleIds || visibleIds.has(n.id))
      .map(n => ({
        id: n.id,
        x: n._x,
        yBottom: n._y + BOX_Y_OFFSET,
        yTop: n._y + BOX_Y_OFFSET - geometryRef.current.levelH / 4,
      }));

    const lines = treeG.selectAll<SVGLineElement, typeof stubData[0]>('.root-stub-line')
      .data(stubData, d => d.id);
    lines.exit().remove();
    lines.enter()
      .append('line')
      .attr('class', 'root-stub-line')
      .attr('stroke', C.link)
      .attr('stroke-width', LINK_WIDTH)
      .merge(lines as any)
      .attr('x1', d => d.x)
      .attr('y1', d => d.yBottom)
      .attr('x2', d => d.x)
      .attr('y2', d => d.yTop);

    const circles = treeG.selectAll<SVGCircleElement, typeof stubData[0]>('.root-stub-circle')
      .data(stubData, d => d.id);
    circles.exit().remove();
    circles.enter()
      .append('circle')
      .attr('class', 'root-stub-circle')
      .attr('stroke', C.link)
      .attr('stroke-width', LINK_WIDTH)
      .attr('fill', 'none')
      .attr('r', 3)
      .merge(circles as any)
      .attr('cx', d => d.x)
      .attr('cy', d => d.yTop);
  }

  function renderLinkData(
    treeG: d3.Selection<SVGGElement, unknown, null, undefined>,
    linkData: { srcId: string; tgtId: string; d: string }[],
  ) {
    const links = treeG.selectAll<SVGPathElement, typeof linkData[0]>('.link')
      .data(linkData, d => `${d.srcId}->${d.tgtId}`);
    links.exit().remove();
    links.enter()
      .append('path')
      .attr('class', 'link')
      .attr('fill', 'none')
      .attr('stroke', C.link)
      .attr('stroke-width', LINK_WIDTH)
      .attr('vector-effect', 'non-scaling-stroke')
      .attr('shape-rendering', 'crispEdges')
      .attr('data-source', d => d.srcId)
      .attr('data-target', d => d.tgtId)
      .attr('d', d => d.d)
      .style('opacity', 1);
    links.attr('d', d => d.d);
  }

  // ─── Main draw effect ───
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !root || !geometry) return;

    const svgW = container.clientWidth;

    // Create or get SVG
    let svg = svgRef.current;
    if (!svg) {
      svg = d3.select(container)
        .append('svg')
        .attr('width', '100%')
        .attr('height', '100%')
        .node() as SVGSVGElement;

      // Clicks on the bands go through to the background.
      d3.select(svg).append('g').attr('class', 'band-group').style('pointer-events', 'none');
      d3.select(svg).append('g').attr('class', 'tree-group');
      d3.select(svg).append('g').attr('class', 'strip-group');
      svgRef.current = svg;

      // Set up zoom once (Right.md §9) — uses refs for all mutable state
      const zoomBehavior = d3.zoom<SVGSVGElement, unknown>()
        .scaleExtent([0.1, 3.0])
        .on('zoom', (event) => {
          if (animatingRef.current) return;

          const t = event.transform;
          // Lock vertical (Right.md §9.1)
          const constrained = d3.zoomIdentity
            .translate(t.x, lastTransformRef.current.y)
            .scale(t.k);

          // Horizontal constraints (Right.md §9.2)
          const treeWidth = fullMaxXRef.current * constrained.k;
          const viewW = svgRef.current!.clientWidth - GEN_STRIP_W;
          let cx = constrained.x;
          if (treeWidth > viewW) {
            const minPadding = 30;
            const maxXPos = viewW - GEN_STRIP_W - minPadding;
            const minXPos = viewW - treeWidth - minPadding;
            cx = Math.max(minXPos, Math.min(cx, maxXPos));
          }

          const finalT = d3.zoomIdentity
            .translate(cx, lastTransformRef.current.y)
            .scale(constrained.k);

          lastTransformRef.current = finalT;
          onZoomChangeRef.current(finalT.k / geometryRef.current.fitK);
          d3.select(svgRef.current!).select<SVGGElement>('.tree-group')
            .attr('transform', finalT.toString());

          updateRightmostVisible(svgRef.current!, finalT);

          // Sync strip (Right.md §5.3)
          if (!animatingRef.current) {
            const rg = tree?.rootGeneration ?? 1;
            renderStrip(svgRef.current!, visibleStartDepthRef.current, maxDepthRef.current, finalT, rg);
          }
        });

      zoomRef.current = zoomBehavior;
      d3.select(svg).call(zoomBehavior);
      d3.select(svg).on('dblclick.zoom', null);

      // Clear selection on SVG background click (set once)
      d3.select(svg).on('click.clear', (event: MouseEvent) => {
        if (Date.now() < suppressClearUntilRef.current) return;
        if (event.target !== svg) return;
        highlightSetRef.current = new Set();
        applyHighlight(new Set());
        onClearSelectionRef.current();
      });
    }

    // Compute tree
    const { topNodes, allFlat, maxX } = computeTree();
    const parentMap = buildParentMap(topNodes);
    fullMaxXRef.current = maxX;
    allFlatRef.current = allFlat;
    parentMapRef.current = parentMap;

    const rootGen = tree?.rootGeneration ?? 1;
    const shiftDir = shiftDirRef.current;
    shiftDirRef.current = 0;

    // Determine view transform (Right.md §4.1 step 5)
    // When a branch is highlighted, anchor on the highlighted branch's rightmost
    // visible node instead of the global maxX (Right.md §11.1)
    const rightPadding = 30 + GEN_STRIP_W;
    const hSet = highlightSetRef.current;
    let anchorX = maxX;
    if (hSet.size > 0) {
      const highlightedVisible = allFlat.filter(n => hSet.has(n.id));
      if (highlightedVisible.length > 0) {
        anchorX = Math.max(...highlightedVisible.map(n => n._x));
      }
    } else if (shiftDir !== 0) {
      let anchorId: string | null = null;
      const base = rightmostVisibleRef.current;
      if (shiftDir > 0) {
        if (base?.depth === maxVisibleDepth - 1) {
          anchorId = base.id;
        } else if (base?.id) {
          const baseNode = findNodeById(root, base.id);
          const eldestChild = baseNode && baseNode.children.length > 0
            ? baseNode.children[baseNode.children.length - 1]
            : null;
          if (eldestChild) {
            anchorId = eldestChild.id;
          } else {
            anchorId = base.id;
          }
        }
      } else {
        if (base?.id) {
          const baseNode = findNodeById(root, base.id);
          const parentId = baseNode?.parentRels?.[0]?.fromId ?? null;
          if (parentId) {
            anchorId = parentId;
          } else {
            anchorId = base.id;
          }
        }
      }

      if (anchorId) {
        const anchorNode = allFlat.find(n => n.id === anchorId);
        if (anchorNode) {
          anchorX = anchorNode._x;
        }
      }
    }
    const hasPrevTransform = prevPosRef.current.size > 0;
    const prevT = lastTransformRef.current;
    const drawnGeometry = drawnGeometryRef.current ?? geometry;
    const k = hasPrevTransform ? prevT.k * geometry.fitK / drawnGeometry.fitK : geometry.fitK;
    // When only the frame's height changed, the people stay where they are.
    const edgeX = svgW - rightPadding;
    const isResize = hasPrevTransform && drawnGeometry !== geometry
      && drawnTreeRef.current?.root === root && drawnTreeRef.current.startDepth === visibleStartDepth;
    const initX = isResize ? edgeX - (edgeX - prevT.x) * k / prevT.k : edgeX - anchorX * k;
    const initY = geometry.topY;
    drawnGeometryRef.current = geometry;
    drawnTreeRef.current = { root, startDepth: visibleStartDepth };
    const newTransform = d3.zoomIdentity.translate(initX, initY).scale(k);

    // Apply initial transform
    lastTransformRef.current = newTransform;
    d3.select(svg)
      .call(zoomRef.current!.transform as any, newTransform);
    d3.select(svg).select<SVGGElement>('.tree-group')
      .attr('transform', newTransform.toString());
    updateRightmostVisible(svg, newTransform);

    // Render strip (Right.md §5)
    renderStrip(svg, visibleStartDepth, maxDepthRef.current, newTransform, rootGen);

    // Determine if this is shift animation or initial render
    if (shiftDir !== 0 && prevPosRef.current.size > 0) {
      // Shift animation (Right.md §6 / §7)
      if (shiftDir > 0) {
        // Shift down: base = nodes that were in previous view and still in new view (shifted up)
        const baseIds = new Set<string>();
        for (const n of allFlat) {
          if (prevPosRef.current.has(n.id)) {
            baseIds.add(n.id);
          }
        }
        // Remove nodes that are newly appearing
        const newNodes = allFlat.filter(n => !prevPosRef.current.has(n.id));
        for (const nn of newNodes) {
          baseIds.delete(nn.id);
        }
        animatedReveal(svg, topNodes, allFlat, parentMap, maxX, baseIds);
      } else {
        // Shift up (Right.md §7): full redraw from scratch
        d3.select(svg).select('.tree-group').selectAll('.node').remove();
        d3.select(svg).select('.tree-group').selectAll('.link').remove();
        d3.select(svg).select('.tree-group').selectAll('.stub-line').remove();
        animatedReveal(svg, topNodes, allFlat, parentMap, maxX, new Set());
      }
    } else if (prevPosRef.current.size === 0) {
      // Initial render with animation (Right.md §4.2)
      animatedReveal(svg, topNodes, allFlat, parentMap, maxX, new Set());
    } else {
      // No shift, just immediate re-render (e.g., data change or node expand)
      renderNodesImmediate(svg, allFlat, parentMap);
      // Check pending highlight (e.g., from node ▼ expand)
      if (pendingHighlightRef.current) {
        const pid = pendingHighlightRef.current;
        highlightSetRef.current = collectFullBranch(pid);
        pendingHighlightRef.current = null;
      }
      if (highlightSetRef.current.size > 0) {
        triggerHighlight();
      }
    }

  }, [root, visibleStartDepth, maxVisibleDepth, tree, geometry, updateRightmostVisible]);

  // ─── Update strip when shift buttons change ───
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || !tree) return;
    const rootGen = tree.rootGeneration ?? 1;
    renderStrip(svg, visibleStartDepth, maxDepthRef.current, lastTransformRef.current, rootGen);
  }, [canShiftUp, canShiftDown, renderStrip, tree, visibleStartDepth]);

  // ─── Dedicated highlight effect — decoupled from animation timing ───
  useEffect(() => {
    if (highlightVersion === 0) return; // skip initial
    const svg = svgRef.current;
    if (!svg) return;
    // Delay to let pending D3 transitions / DOM mutations settle
    const raf = requestAnimationFrame(() => {
      applyHighlight(highlightSetRef.current);
    });
    return () => cancelAnimationFrame(raf);
  }, [highlightVersion, applyHighlight]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      animTimersRef.current.forEach(t => clearTimeout(t));
      if (svgRef.current) {
        svgRef.current.remove();
        svgRef.current = null;
      }
    };
  }, []);

  return (
    <div style={{ width: '100%', height: '100%', position: 'relative' }}>
      <div
        ref={containerRef}
        style={{ width: '100%', height: '100%' }}
      />
      {rendering && (
        <div style={{
          position: 'absolute', inset: 0,
          display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
          paddingTop: 16, pointerEvents: 'all', cursor: 'wait',
        }}>
          <div style={{
            background: 'rgba(30,41,59,0.75)', color: '#e2e8f0',
            borderRadius: 6, padding: '6px 18px',
            fontSize: 13, fontFamily: '"Noto Sans SC", "PingFang SC", "Source Han Sans SC", sans-serif',
          }}>
            家谱绘制中
          </div>
        </div>
      )}
    </div>
  );
});

FamilyHisto.displayName = 'FamilyHisto';
