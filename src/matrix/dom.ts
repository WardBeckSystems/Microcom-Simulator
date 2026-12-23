/**
 * Small DOM (Document Object Model) helpers (no framework) and the formats of production names and times.
 *
 * Why a separate file: each view of the matrix page uses these helpers.
 */

/** A child for `element`: a node, text, a number, or nothing. */
type Child = Node | string | number | null | undefined | false;

/** Makes an element with attributes and children. */
export function element<TagName extends keyof HTMLElementTagNameMap>(
  tag: TagName, attributes: Record<string, string | number | boolean | undefined> = {}, ...children: Child[]
): HTMLElementTagNameMap[TagName] {
  const node = document.createElement(tag);
  for (const [attributeName, attributeValue] of Object.entries(attributes)) {
    if (attributeValue === undefined || attributeValue === false) continue;
    node.setAttribute(attributeName, attributeValue === true ? '' : String(attributeValue));
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : String(child));
  }
  return node;
}

/** Makes a button that calls `onClick`. */
export function button(label: string, onClick: (mouseEvent: MouseEvent) => void,
  attributes: Record<string, string | undefined> = {}): HTMLButtonElement {
  const control = element('button', { type: 'button', class: 'btn', ...attributes }, label);
  control.addEventListener('click', onClick);
  return control;
}

/** Makes a panel section with a header and a body. */
export function panel(title: string, ...body: Child[]): { root: HTMLElement; head: HTMLElement; body: HTMLElement } {
  const head = element('header', { class: 'panel-head' }, element('h2', {}, title));
  const panelBody = element('div', { class: 'panel-body' }, ...body);
  const root = element('section', { class: 'panel' }, head, panelBody);
  return { root, head, body: panelBody };
}

/** The prefix of the production names. */
let facilityPrefix = 'PROD';
/** Sets the prefix from the engine profile (the facilities are productions: PROD01..PROD32). */
export function setFacilityPrefix(prefix: string | undefined) { if (prefix) facilityPrefix = prefix; }
/** Gives the name of production `facilityIndex` (0-based), for example PROD01. */
export const formatFacility = (facilityIndex: number) => `${facilityPrefix}${String(facilityIndex + 1).padStart(2, '0')}`;

/** Gives a time in s as HH:MM:SS.mmm (local time). */
export function formatTime(seconds: number): string {
  const date = new Date(seconds * 1000);
  const pad = (value: number, digits = 2) => String(value).padStart(digits, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}
