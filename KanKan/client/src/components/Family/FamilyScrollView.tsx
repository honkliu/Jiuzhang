import React, { forwardRef, memo, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Box } from '@mui/material';
import type { FamilyNode, FamilyTreeDto } from '@/services/family.service';
import { KAITI_FONT, ensureKaitiFont } from '@/utils/kaitiFont';

const BoxAny = Box as any;

const PAPER = '#f6f0e1';
const INK = '#2b2622';
const HIGHLIGHT = 'rgb(42,175,71)';

const NAME_SIZE = 28;
const NOTE_SIZE = 13;
const NOTE_COLUMN = 16;
const CIRCLE_R = 5;
const NAME_TOP = 10;
const COUNT_GAP = 8;
const COUNT_BOTTOM = CIRCLE_R + 5;
/** Bands above and below the generations, for the links to hidden generations and the arrows. */
const ARROW_BAND = 28;
const HIDDEN_STUB = 18;
const PERSON_GAP = 38;
const CANVAS_PADDING = 28;
const STRIP_WIDTH = 44;
/** The tree view's pace: one more person is drawn every 10 ms. */
const REVEAL_STEP_MS = 10;
const DRAG_THRESHOLD = 4;
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 3;
const STRIP_FONT_SIZE = 20;
const MAX_EDUCATION_CHARS = 6;

const DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

function chineseNumber(value: number): string {
  if (value < 10) return DIGITS[value] ?? String(value);
  if (value < 100) {
    const tens = Math.floor(value / 10);
    return `${tens === 1 ? '' : DIGITS[tens]}十${value % 10 ? DIGITS[value % 10] : ''}`;
  }
  return Array.from(String(value), digit => DIGITS[Number(digit)] ?? digit).join('');
}

/** Generations use the genealogy numerals 廿, 卅 and 卌 for the twenties, thirties and forties. */
function generationLabel(value: number): string {
  const tens = ({ 2: '廿', 3: '卅', 4: '卌' } as Record<number, string>)[Math.floor(value / 10)];
  return `${tens ? tens + (value % 10 ? DIGITS[value % 10] : '') : chineseNumber(value)}世`;
}

/** Length of vertical text. Latin letters and digits are turned sideways and take about half the space. */
function textLength(text: string, size: number): number {
  return Math.ceil(Array.from(text).reduce((sum, char) => sum + (char.codePointAt(0)! >= 0x2e80 ? 1 : 0.6), 0) * size);
}

function givenName(name: string, surname?: string): string {
  const family = surname?.trim();
  return family && name.length > family.length && name.startsWith(family) ? name.slice(family.length).trim() : name;
}

function lineageTag(node: FamilyNode): string {
  const rel = node.parentRels.find(item => item.displayTag?.trim() || item.lineageType?.trim());
  const tag = rel?.displayTag?.trim()
    || (rel?.lineageType === 'adoptive' ? '继子' : rel?.lineageType === 'biological' ? '出继' : '');
  return tag.split('·')[0]?.trim() ?? '';
}

function educationNote(node: FamilyNode): string {
  const education = node.education?.trim() ?? '';
  return education.length <= MAX_EDUCATION_CHARS ? education : '';
}

const isDaughter = (node: FamilyNode) => node.gender === 'female';

interface PlacedPerson {
  node: FamilyNode;
  /** One position in the tree. An adopted person is drawn under both families, with the same personId. */
  key: string;
  personId: string;
  depth: number;
  parent: PlacedPerson | null;
  children: PlacedPerson[];
  /** Horizontal distance from the parent, then the absolute position once the whole tree is placed. */
  x: number;
  name: string;
  nameHeight: number;
  spouses: string[];
  rank: string;
  notes: string[];
  sonCount: string;
  daughterCount: string;
  /** Takes up room in the visible generations. */
  placed: boolean;
}

function personHeight(person: PlacedPerson): number {
  return Math.max(person.nameHeight, ...[...person.spouses, ...person.notes].map(text => textLength(text, NOTE_SIZE)));
}

/** How far the person's rank and notes reach to the right of the middle of the name. */
const rightReach = (person: PlacedPerson) =>
  NAME_SIZE / 2 + (person.rank ? NOTE_COLUMN : 0) + person.notes.length * NOTE_COLUMN;

const rightmost = (people: PlacedPerson[]) => people.reduce((best, person) => (person.x > best.x ? person : best));

/** The keys of the person's line up to the root and of all descendants, like the tree view's selection. */
function collectBranch(person: PlacedPerson, branch: Set<string>) {
  for (let current: PlacedPerson | null = person; current; current = current.parent) branch.add(current.key);
  const addDescendants = (parent: PlacedPerson) => parent.children.forEach(child => {
    branch.add(child.key);
    addDescendants(child);
  });
  addDescendants(person);
}

interface ScrollLayout {
  /** Everyone in the tree, so a selection can follow a branch through the hidden generations. */
  people: PlacedPerson[];
  visible: PlacedPerson[];
  startDepth: number;
  /** `lineY` is where a generation starts: its dots, the line joining them and the strip's divider. */
  rows: { lineY: number; nameTop: number }[];
  /** Where the generation after the last visible one would start. */
  endY: number;
  hasMore: boolean;
  width: number;
  height: number;
  /** Scale at which the sheet exactly fills the frame's height. */
  fitScale: number;
}

/**
 * The frame always has room for `maxVisibleDepth` equal generations, whichever of them are shown.
 * With `revealed`, only those people and the ancestors above them take up room.
 */
function layoutTree(
  root: FamilyNode, surname: string | undefined, startDepth: number, maxVisibleDepth: number, frameHeight: number,
  revealed?: Set<string>,
): ScrollLayout {
  const people: PlacedPerson[] = [];
  const isVisible = (depth: number) => depth >= startDepth && depth < startDepth + maxVisibleDepth;
  let generations = 0;
  let contentHeight = 0;
  let countHeight = 0;

  /** Places a branch around x = 0 and returns how far it reaches to each side in every generation. */
  const place = (node: FamilyNode, parent: PlacedPerson | null, rank: string) => {
    const depth = parent ? parent.depth + 1 : 0;
    const name = givenName(node.name, surname);
    const daughters = node.children.filter(isDaughter).length;
    const sons = node.children.length - daughters;
    const person: PlacedPerson = {
      node,
      key: parent ? `${parent.key}/${node.id}` : node.id,
      personId: node.canonicalPersonId ?? node.id,
      depth,
      parent,
      children: [],
      x: 0,
      name,
      nameHeight: textLength(name, NAME_SIZE),
      spouses: node.spouses.map(spouse => spouse.name),
      rank,
      notes: [lineageTag(node), node.briefNote?.trim() ?? '', educationNote(node)].filter(Boolean),
      sonCount: sons ? `子${chineseNumber(sons)}` : '',
      daughterCount: daughters ? `女${chineseNumber(daughters)}` : '',
      placed: false,
    };
    people.push(person);
    generations = Math.max(generations, depth + 1);
    contentHeight = Math.max(contentHeight, personHeight(person));
    countHeight = Math.max(countHeight, textLength(person.sonCount, NOTE_SIZE), textLength(person.daughterCount, NOTE_SIZE));

    const left: number[] = [];
    const right: number[] = [];
    let son = 0;
    // The last child is the eldest: it hangs straight under the parent and the others follow to its left.
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      const child = node.children[i];
      if (!isDaughter(child)) son += 1;
      const branch = place(child, person, isDaughter(child) ? '' : `行${chineseNumber(son)}`);
      let x = 0;
      if (person.children.length > 0) {
        x = Infinity;
        for (let d = 0; d < Math.min(left.length, branch.right.length); d += 1) {
          x = Math.min(x, left[d] - PERSON_GAP - branch.right[d]);
        }
        if (x === Infinity) x = 0;
      }
      branch.person.x = x;
      person.children.push(branch.person);
      for (let d = 0; d < branch.left.length; d += 1) {
        left[d] = Math.min(left[d] ?? Infinity, x + branch.left[d]);
        right[d] = Math.max(right[d] ?? -Infinity, x + branch.right[d]);
      }
    }

    // Hidden generations take no room.
    person.placed = isVisible(depth) && (!revealed || revealed.has(person.key) || person.children.some(child => child.placed));
    left.unshift(person.placed ? -NAME_SIZE / 2 - person.spouses.length * NOTE_COLUMN : Infinity);
    right.unshift(person.placed ? rightReach(person) : -Infinity);
    return { person, left, right };
  };

  const { left, right } = place(root, null, '');
  const minX = left.reduce((min, value) => Math.min(min, value), Infinity);
  const maxX = right.reduce((max, value) => Math.max(max, value), -Infinity);
  // Parents come before their children in the list, so their absolute position is already known.
  people.forEach(person => {
    person.x += person.parent ? person.parent.x : CANVAS_PADDING - minX;
  });

  // A generation runs from its own line down to its children's line, and holds the count of those children.
  // Rows stretch to fill a tall frame. In a short one the whole sheet is scaled down.
  const minHeight = ARROW_BAND * 2 + maxVisibleDepth * (NAME_TOP + contentHeight + COUNT_GAP + countHeight + COUNT_BOTTOM);
  const height = Math.max(minHeight, frameHeight);
  const rowHeight = (height - ARROW_BAND * 2) / maxVisibleDepth;
  const rows = Array.from({ length: Math.min(maxVisibleDepth, generations - startDepth) }, (_, index) => {
    const lineY = ARROW_BAND + index * rowHeight;
    return { lineY, nameTop: lineY + NAME_TOP };
  });
  const endY = ARROW_BAND + rows.length * rowHeight;
  const hasMore = startDepth + rows.length < generations;

  return {
    people,
    visible: people.filter(person => isVisible(person.depth) && (!revealed || revealed.has(person.key))),
    startDepth, rows, endY, hasMore,
    width: maxX - minX + CANVAS_PADDING * 2,
    height,
    fitScale: frameHeight > 0 ? frameHeight / height : 1,
  };
}

/**
 * Text from top to bottom, each Chinese character in its own square. In a vertical writing mode the browser places
 * characters sideways by their font's baseline, which on iPhone moves a name whose characters come from different fonts.
 */
const StackedText: React.FC<{ text: string }> = ({ text }) => (
  <>
    {(text.match(/\p{Script=Han}|\P{Script=Han}+/gu) ?? []).map((part, i) => (
      <span
        key={i}
        style={/\p{Script=Han}/u.test(part)
          ? { display: 'block', width: '1em', height: '1em', textAlign: 'center' }
          : { display: 'block', width: '1em', writingMode: 'vertical-rl' }}
      >
        {part}
      </span>
    ))}
  </>
);

interface VerticalTextProps {
  text: string;
  size: number;
  left: number;
  top?: number;
  bottom?: number;
}

const VerticalText: React.FC<VerticalTextProps> = ({ text, size, left, top, bottom }) => (
  <span style={{
    position: 'absolute', left, top, bottom,
    width: size, fontSize: size, lineHeight: 1, whiteSpace: 'nowrap',
  }}>
    <StackedText text={text} />
  </span>
);

/** Which position was clicked for a person, so only that branch is selected when they are drawn twice. */
export type PickedKeys = Record<string, string>;

interface FamilySheetProps {
  layout: ScrollLayout;
  /** Keys of the selected branch. */
  branch: Set<string>;
  /** The selected branch's lines turn green once everyone is drawn, like in the tree view. */
  highlightLinks: boolean;
  onPickedKeysChange: React.Dispatch<React.SetStateAction<PickedKeys>>;
  onNodeClick: (node: FamilyNode) => void;
  onExpandDepth: (personId: string) => void;
}

const FamilySheet = memo<FamilySheetProps>(({
  layout, branch, highlightLinks, onPickedKeysChange, onNodeClick, onExpandDepth,
}) => {
  const { people, visible, startDepth, rows, endY, width, height } = layout;
  const rowOf = (person: PlacedPerson) => rows[person.depth - startDepth];
  const hasHiddenChildren = (person: PlacedPerson) => person.children.length > 0 && !rows[person.depth - startDepth + 1];

  const pickPosition = (person: PlacedPerson) =>
    onPickedKeysChange(current => ({ ...current, [person.personId]: person.key }));

  const stemTop = (person: PlacedPerson) => rowOf(person).nameTop + person.nameHeight + 4;

  const linkPath = (person: PlacedPerson) => {
    if (!person.placed || !person.parent) return '';
    const row = rowOf(person);
    const parentY = rowOf(person.parent) ? stemTop(person.parent) : row.lineY - HIDDEN_STUB;
    return `M${person.x},${row.lineY}H${person.parent.x}V${parentY}`;
  };

  const links = [
    ...people.map(person => {
      const placedChildren = person.children.filter(child => child.placed);
      return placedChildren.length > 0 ? linkPath(placedChildren[placedChildren.length - 1]) : '';
    }),
    ...visible.filter(hasHiddenChildren).map(person => `M${person.x},${stemTop(person)}V${endY}`),
  ].join('');

  return (
    <>
      <svg width={width} height={height} style={{ position: 'absolute', left: 0, top: 0 }}>
        <path d={links} fill="none" stroke={INK} strokeWidth={1.2} />
        {highlightLinks && (
          <path
            d={people.filter(person => branch.has(person.key)).map(linkPath).join('')}
            fill="none" stroke={HIGHLIGHT} strokeWidth={2}
          />
        )}
        {visible.map(person => (
          <circle
            key={person.key}
            cx={person.x} cy={rowOf(person).lineY} r={CIRCLE_R}
            fill={PAPER} stroke={branch.has(person.key) ? HIGHLIGHT : INK} strokeWidth={1.2}
          />
        ))}
      </svg>

      {visible.map(person => {
        const leftWidth = NAME_SIZE / 2 + person.spouses.length * NOTE_COLUMN;
        const noteLeft = leftWidth + NAME_SIZE / 2 + 3;
        const rankWidth = person.rank ? NOTE_COLUMN : 0;
        const childrenTop = rows[person.depth - startDepth + 1]?.lineY ?? endY;
        const countBottom = height - childrenTop + COUNT_BOTTOM;
        return (
          <React.Fragment key={person.key}>
            <BoxAny
              data-person-id={person.personId}
              data-person-key={person.key}
              onClick={(event: React.MouseEvent) => {
                event.stopPropagation();
                pickPosition(person);
                onNodeClick(person.node);
              }}
              onContextMenu={(event: React.MouseEvent) => event.preventDefault()}
              sx={{
                position: 'absolute', cursor: 'pointer',
                left: person.x - leftWidth,
                top: rowOf(person).nameTop,
                width: leftWidth + NAME_SIZE / 2 + rankWidth + person.notes.length * NOTE_COLUMN,
                height: personHeight(person),
                color: branch.has(person.key) ? HIGHLIGHT : INK,
                '&:hover': { bgcolor: 'rgba(42,175,71,0.10)' },
              }}
            >
              <VerticalText text={person.name} size={NAME_SIZE} left={leftWidth - NAME_SIZE / 2} top={0} />
              {person.spouses.map((spouse, i) => (
                <VerticalText
                  key={i} text={spouse} size={NOTE_SIZE} top={0}
                  left={leftWidth - NAME_SIZE / 2 - (i + 1) * NOTE_COLUMN}
                />
              ))}
              {person.rank && (
                <VerticalText
                  text={person.rank} size={NOTE_SIZE} left={noteLeft}
                  top={Math.max(0, person.nameHeight - textLength(person.rank, NOTE_SIZE))}
                />
              )}
              {person.notes.map((note, i) => (
                <VerticalText
                  key={i} text={note} size={NOTE_SIZE} top={0}
                  left={noteLeft + rankWidth + i * NOTE_COLUMN}
                />
              ))}
            </BoxAny>

            {person.sonCount && (
              <VerticalText
                text={person.sonCount} size={NOTE_SIZE}
                left={person.x + 5} bottom={countBottom}
              />
            )}
            {person.daughterCount && (
              <VerticalText
                text={person.daughterCount} size={NOTE_SIZE}
                left={person.sonCount ? person.x - 5 - NOTE_SIZE : person.x + 5} bottom={countBottom}
              />
            )}
            {hasHiddenChildren(person) && (
              <div
                onClick={event => {
                  event.stopPropagation();
                  pickPosition(person);
                  onExpandDepth(person.personId);
                }}
                style={{
                  position: 'absolute', left: person.x - 10, top: endY, width: 20,
                  textAlign: 'center', fontSize: 14, lineHeight: '20px', cursor: 'pointer',
                }}
              >
                ▼
              </div>
            )}
          </React.Fragment>
        );
      })}
    </>
  );
});

FamilySheet.displayName = 'FamilySheet';

export interface FamilyScrollViewHandle {
  /** Selects every position of the person and scrolls to them. */
  showPerson: (personId: string) => void;
  /** Scrolls to the person, at the position that was clicked if they are drawn twice. */
  centerOnPerson: (personId: string) => void;
  /** Back to 100%, staying with the given person if they are in view, or else with the rightmost person in view. */
  resetZoom: (personId: string | null) => void;
}

interface FamilyScrollViewProps extends Omit<FamilySheetProps, 'layout' | 'branch' | 'highlightLinks'> {
  selectedPersonId: string | null;
  pickedKeys: PickedKeys;
  root: FamilyNode;
  tree: FamilyTreeDto | null;
  visibleStartDepth: number;
  maxVisibleDepth: number;
  isMobile: boolean;
  onClearSelection: () => void;
  onShiftUp: () => void;
  onShiftDown: () => void;
  /** 1 is the size at which the generations fill the frame. */
  onZoomChange: (zoom: number) => void;
}

/** The tree view's drawing order: from the right, children before their parents. */
interface Reveal {
  /** People who were already drawn before the generations shifted down. */
  base: string[];
  order: string[];
  count: number;
}

/** The family tree drawn like a printed genealogy, as one continuous sheet read from right to left. */
export const FamilyScrollView = forwardRef<FamilyScrollViewHandle, FamilyScrollViewProps>(({
  root, tree, visibleStartDepth, maxVisibleDepth, selectedPersonId, pickedKeys, onPickedKeysChange, isMobile,
  onNodeClick, onExpandDepth, onClearSelection, onShiftUp, onShiftDown, onZoomChange,
}, ref) => {
  const [{ frameWidth, frameHeight }, setFrame] = useState({ frameWidth: 0, frameHeight: 0 });
  /** 1 is the size at which the generations fill the frame. */
  const [zoom, setZoom] = useState(1);
  const layout = useMemo(
    () => layoutTree(root, tree?.surname, visibleStartDepth, maxVisibleDepth, frameHeight),
    [root, tree?.surname, visibleStartDepth, maxVisibleDepth, frameHeight],
  );
  const { people, visible, rows, hasMore, width, height, fitScale } = layout;

  // Closing the person panel keeps the branch highlighted, like in the tree view. Only a background click clears it.
  const [highlightedId, setHighlightedId] = useState(selectedPersonId);
  const [lastSelectedId, setLastSelectedId] = useState(selectedPersonId);
  if (selectedPersonId !== lastSelectedId) {
    setLastSelectedId(selectedPersonId);
    if (selectedPersonId) setHighlightedId(selectedPersonId);
  }
  const branch = useMemo(() => {
    const selected = new Set<string>();
    people
      .filter(person => person.personId === highlightedId && (pickedKeys[person.personId] ?? person.key) === person.key)
      .forEach(person => collectBranch(person, selected));
    return selected;
  }, [people, highlightedId, pickedKeys]);

  const [reveal, setReveal] = useState<Reveal | null>(null);
  const drawn = useMemo(() => {
    if (!reveal) return layout;
    const partial = layoutTree(
      root, tree?.surname, visibleStartDepth, maxVisibleDepth, frameHeight,
      new Set([...reveal.base, ...reveal.order.slice(0, reveal.count)]),
    );
    const placed = partial.people.filter(person => person.placed);
    // The generations changed while people were still being drawn.
    if (placed.length === 0) return layout;
    // The rightmost person keeps the place they have in the finished sheet.
    const shift = rightmost(layout.visible).x - rightmost(placed).x;
    partial.people.forEach(person => {
      person.x += shift;
    });
    return { ...partial, width: layout.width };
  }, [reveal, layout, root, tree?.surname, visibleStartDepth, maxVisibleDepth, frameHeight]);
  const drawnBranch = useMemo(
    () => (reveal ? new Set(reveal.base.filter(key => branch.has(key))) : branch),
    [reveal, branch],
  );
  const shiftRef = useRef<{ direction: 1 | -1; anchorKey: string | null } | null>(null);
  /** Who was on the sheet when it was last finished. */
  const finishedKeysRef = useRef<Set<string> | null>(null);
  const shownRef = useRef<{ root: FamilyNode; startDepth: number } | null>(null);
  const dragRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const suppressClickRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const scale = fitScale * zoom;
  /** Blank space that lets even the leftmost person be brought to the right edge, like in the tree view. */
  const leftRoom = Math.max(0, frameWidth - STRIP_WIDTH - Math.min(...visible.map(person => person.x + rightReach(person) + CANVAS_PADDING)) * scale);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const measure = () => setFrame({ frameWidth: container.clientWidth, frameHeight: container.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    onPickedKeysChange(current => (highlightedId && current[highlightedId]
      ? { [highlightedId]: current[highlightedId] }
      : {}));
  }, [highlightedId, onPickedKeysChange]);

  /** How far to scroll so that the person's place in the finished sheet is next to the strip. */
  const distanceToEdge = (person: PlacedPerson, atScale = scale) => {
    const container = containerRef.current;
    const sheet = sheetRef.current;
    if (!container || !sheet) return 0;
    return sheet.getBoundingClientRect().left + (person.x + rightReach(person) + CANVAS_PADDING) * atScale
      - (container.getBoundingClientRect().right - STRIP_WIDTH);
  };

  const peopleInView = () => {
    const view = containerRef.current?.getBoundingClientRect();
    const sheet = sheetRef.current?.getBoundingClientRect();
    if (!view || !sheet) return [];
    return visible.filter(({ x }) => {
      const screenX = sheet.left + x * scale;
      return screenX >= view.left && screenX <= view.right - STRIP_WIDTH;
    });
  };

  useImperativeHandle(ref, () => {
    const scrollToPerson = (personId: string, pickedKey?: string) => {
      const container = containerRef.current;
      const positions = Array.from(container?.querySelectorAll<HTMLElement>(`[data-person-id="${personId}"]`) ?? []);
      const target = positions.find(position => position.dataset.personKey === pickedKey) ?? positions[0];
      const person = visible.find(({ key }) => key === target?.dataset.personKey);
      if (!container || !target || !person) return;
      const view = container.getBoundingClientRect();
      const { top, bottom } = target.getBoundingClientRect();
      container.scrollBy({
        left: distanceToEdge(person),
        top: (top + bottom - view.top - view.bottom) / 2,
        behavior: 'smooth',
      });
    };
    return {
      showPerson(personId: string) {
        onPickedKeysChange({});
        scrollToPerson(personId);
      },
      centerOnPerson(personId: string) {
        requestAnimationFrame(() => scrollToPerson(personId, pickedKeys[personId]));
      },
      resetZoom(personId: string | null) {
        const container = containerRef.current;
        if (!container) return;
        const inView = peopleInView();
        const candidates = inView.length > 0 ? inView : visible;
        const anchor = candidates.find(person => person.personId === personId && (pickedKeys[person.personId] ?? person.key) === person.key)
          ?? candidates.reduce((best, person) => (person.x + rightReach(person) > best.x + rightReach(best) ? person : best));
        flushSync(() => {
          setZoom(1);
          onZoomChange(1);
        });
        container.scrollLeft += distanceToEdge(anchor, fitScale);
      },
    };
  });

  /** Follows the rightmost person in view in the deepest row, like the tree view: down to their children or up to their parent. */
  const shiftGenerations = (direction: 1 | -1) => {
    const base = peopleInView().reduce<PlacedPerson | null>((best, person) => (
      !best || person.depth > best.depth || (person.depth === best.depth && person.x > best.x) ? person : best
    ), null);
    const isLastRow = base?.depth === visibleStartDepth + rows.length - 1;
    const next = direction > 0 ? !isLastRow && base?.children[0] : base?.parent;
    shiftRef.current = { direction, anchorKey: (next || base)?.key ?? null };
    if (direction > 0) onShiftDown();
    else onShiftUp();
  };

  // After a shift the selected branch, or else the person being followed, goes to the right edge.
  // The first drawing and the strip's arrows draw people one by one. Everything else is drawn at once, like in the tree view.
  useLayoutEffect(() => {
    const shift = shiftRef.current;
    const shown = shownRef.current;
    const finishedKeys = finishedKeysRef.current;
    shiftRef.current = null;
    if (shown && finishedKeys && shown.root === root && shown.startDepth === visibleStartDepth) return;
    shownRef.current = { root, startDepth: visibleStartDepth };

    const container = containerRef.current;
    if (shown && container) {
      const selected = visible.filter(person => branch.has(person.key));
      const anchors = selected.length > 0 ? selected : visible.filter(person => person.key === shift?.anchorKey);
      container.scrollLeft += distanceToEdge(rightmost(anchors.length > 0 ? anchors : visible));
    }

    const keys = visible.map(person => person.key);
    const base = shift?.direction === 1 ? keys.filter(key => finishedKeys?.has(key)) : [];
    const order = finishedKeys && !shift ? [] : visible
      .filter(person => !base.includes(person.key))
      .sort((a, b) => b.x - a.x || b.depth - a.depth)
      .map(person => person.key);
    if (order.length === 0) {
      finishedKeysRef.current = new Set(keys);
      setReveal(null);
    } else {
      setReveal({ base, order, count: 1 });
    }
  }, [root, visibleStartDepth, visible]);

  const isRevealing = reveal !== null;
  useEffect(() => {
    if (!isRevealing) return;
    const start = performance.now();
    const timer = window.setInterval(() => {
      const count = Math.floor((performance.now() - start) / REVEAL_STEP_MS) + 1;
      setReveal(current => {
        if (!current || count > current.order.length) return null;
        return { ...current, count };
      });
    }, REVEAL_STEP_MS);
    return () => window.clearInterval(timer);
  }, [isRevealing]);

  useEffect(() => {
    if (!isRevealing && shownRef.current) finishedKeysRef.current = new Set(visible.map(person => person.key));
  }, [isRevealing, visible]);

  // Wheel and pinch zoom like the tree view. React's own wheel and touch handlers cannot cancel the browser's scroll.
  useEffect(() => {
    const container = containerRef.current;
    const sheet = sheetRef.current;
    if (!container || !sheet) return;

    /** Zooms so that the point of the sheet under `from` ends up under `to`. */
    const zoomAt = (factor: number, from: { x: number; y: number }, to = from) => {
      const before = sheet.getBoundingClientRect();
      const current = before.width / width / fitScale;
      const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, current * factor));
      flushSync(() => {
        setZoom(next);
        onZoomChange(next);
      });
      const after = sheet.getBoundingClientRect();
      container.scrollLeft += after.left + (from.x - before.left) * (next / current) - to.x;
      container.scrollTop += after.top + (from.y - before.top) * (next / current) - to.y;
    };

    const handleWheel = (event: WheelEvent) => {
      if (!event.deltaY) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 0.05 : event.deltaMode ? 1 : 0.002;
      zoomAt(2 ** (-event.deltaY * unit * (event.ctrlKey ? 10 : 1)), { x: event.clientX, y: event.clientY });
    };

    let pinch: { x: number; y: number; distance: number } | null = null;
    const readPinch = ({ touches: [a, b] }: TouchEvent) => ({
      x: (a.clientX + b.clientX) / 2,
      y: (a.clientY + b.clientY) / 2,
      distance: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
    });
    const handleTouchChange = (event: TouchEvent) => {
      pinch = event.touches.length === 2 ? readPinch(event) : null;
    };
    const handleTouchMove = (event: TouchEvent) => {
      if (!pinch || event.touches.length !== 2) return;
      event.preventDefault();
      const next = readPinch(event);
      zoomAt(next.distance / pinch.distance, pinch, next);
      pinch = next;
    };

    container.addEventListener('wheel', handleWheel, { passive: false });
    container.addEventListener('touchstart', handleTouchChange, { passive: true });
    container.addEventListener('touchmove', handleTouchMove, { passive: false });
    container.addEventListener('touchend', handleTouchChange);
    container.addEventListener('touchcancel', handleTouchChange);
    return () => {
      container.removeEventListener('wheel', handleWheel);
      container.removeEventListener('touchstart', handleTouchChange);
      container.removeEventListener('touchmove', handleTouchMove);
      container.removeEventListener('touchend', handleTouchChange);
      container.removeEventListener('touchcancel', handleTouchChange);
    };
  }, [width, fitScale, onZoomChange]);

  useEffect(() => {
    onZoomChange(1);
  }, [onZoomChange]);

  useEffect(() => {
    ensureKaitiFont();
  }, []);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    suppressClickRef.current = false;
    // The sheet covers the whole container, so a press on the container itself is on its scrollbar.
    if (event.pointerType === 'mouse' && event.button === 0 && event.target !== event.currentTarget) {
      dragRef.current = { x: event.clientX, y: event.clientY, moved: false };
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (!(event.buttons & 1)) {
      dragRef.current = null;
      return;
    }
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      drag.moved = true;
      suppressClickRef.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    event.currentTarget.scrollLeft -= dx;
    event.currentTarget.scrollTop -= dy;
    drag.x = event.clientX;
    drag.y = event.clientY;
  };

  const endDrag = () => {
    dragRef.current = null;
  };

  const arrowSize = Math.min(fitScale, scale);
  const arrowStyle: React.CSSProperties = {
    position: 'sticky', zIndex: 1, flexShrink: 0, height: ARROW_BAND * arrowSize,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    fontSize: 16 * arrowSize, lineHeight: 1, backgroundColor: PAPER, userSelect: 'none',
  };

  return (
    <BoxAny sx={{
      flex: 1, minWidth: 0, display: 'flex', boxSizing: 'border-box',
      p: isMobile ? 1 : 2, pb: isMobile ? '60px' : 2,
      bgcolor: PAPER, color: INK, fontFamily: KAITI_FONT,
    }}>
      <BoxAny sx={{ flex: 1, minWidth: 0, display: 'flex', p: '3px', border: `3px solid ${INK}` }}>
        <BoxAny sx={{
          flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', position: 'relative',
          border: `1px solid ${INK}`,
        }}>
          {/* Right-to-left scrolling starts at the right edge and stays there when the width changes. */}
          <BoxAny
            ref={containerRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onClickCapture={(event: React.MouseEvent) => {
              if (!suppressClickRef.current) return;
              suppressClickRef.current = false;
              event.stopPropagation();
            }}
            onClick={() => {
              setHighlightedId(null);
              onClearSelection();
            }}
            style={{ overflowY: zoom > 1 ? 'auto' : 'hidden' }}
            sx={{
              // The horizontal scrollbar is always there, so the frame's height does not depend on the sheet's width.
              flex: 1, minHeight: 0, overflowX: 'scroll', direction: 'rtl', userSelect: 'none',
              touchAction: 'pan-x pan-y',
            }}
          >
            <BoxAny style={{ paddingLeft: leftRoom }} sx={{ display: 'flex', width: 'max-content', minWidth: '100%', minHeight: '100%', boxSizing: 'border-box' }}>
              <BoxAny onClick={(event: React.MouseEvent) => event.stopPropagation()} sx={{
                position: 'sticky', right: 0, zIndex: 1, flexShrink: 0, boxSizing: 'border-box',
                width: STRIP_WIDTH, bgcolor: PAPER, borderLeft: `1px solid ${INK}`, direction: 'ltr',
                display: 'flex', flexDirection: 'column',
              }}>
                <div
                  onClick={visibleStartDepth > 0 ? () => shiftGenerations(-1) : undefined}
                  style={{ ...arrowStyle, top: 0, cursor: visibleStartDepth > 0 ? 'pointer' : 'default' }}
                >
                  {visibleStartDepth > 0 && '▲'}
                </div>
                {rows.map((row, index) => (
                  <React.Fragment key={index}>
                    {(index > 0 || visibleStartDepth > 0) && (
                      <div style={{
                        position: 'absolute', left: 0, right: 0, top: row.lineY * scale, height: 1,
                        transform: 'translateY(-50%)', backgroundColor: INK,
                      }} />
                    )}
                    <div style={{
                      position: 'absolute', left: 0, right: 0, top: row.nameTop * scale,
                      display: 'flex', justifyContent: 'center',
                      fontSize: STRIP_FONT_SIZE * Math.min(1, scale * 1.2), fontWeight: 700, lineHeight: 1,
                    }}>
                      <div>
                        <StackedText text={generationLabel((tree?.rootGeneration ?? 1) + visibleStartDepth + index)} />
                      </div>
                    </div>
                  </React.Fragment>
                ))}
                <div
                  onClick={hasMore ? () => shiftGenerations(1) : undefined}
                  style={{
                    ...arrowStyle, bottom: 0, marginTop: 'auto', cursor: hasMore ? 'pointer' : 'default',
                    borderTop: hasMore ? `1px solid ${INK}` : undefined, boxSizing: 'border-box',
                  }}
                >
                  {hasMore && '▼'}
                </div>
              </BoxAny>

              <BoxAny ref={sheetRef} style={{ width: width * scale, height: height * scale }} sx={{ position: 'relative', flexShrink: 0, direction: 'ltr' }}>
                <div style={{ position: 'absolute', left: 0, top: 0, width, height, transform: `scale(${scale})`, transformOrigin: '0 0' }}>
                  <FamilySheet
                    layout={drawn}
                    branch={drawnBranch}
                    highlightLinks={!isRevealing}
                    onPickedKeysChange={onPickedKeysChange}
                    onNodeClick={node => {
                      setHighlightedId(node.canonicalPersonId ?? node.id);
                      onNodeClick(node);
                    }}
                    onExpandDepth={onExpandDepth}
                  />
                </div>
              </BoxAny>
            </BoxAny>
          </BoxAny>
          {isRevealing && (
            <div style={{
              position: 'absolute', inset: 0, zIndex: 2, cursor: 'wait',
              display: 'flex', alignItems: 'flex-start', justifyContent: 'center', paddingTop: 16,
            }}>
              <div style={{ backgroundColor: INK, color: PAPER, padding: '6px 18px', fontSize: 15 }}>家谱绘制中</div>
            </div>
          )}
        </BoxAny>
      </BoxAny>
    </BoxAny>
  );
});

FamilyScrollView.displayName = 'FamilyScrollView';
