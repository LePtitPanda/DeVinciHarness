const icon = (paths: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
export const ICONS = {
  pen: icon('<path d="m4 20 1-5L16 4a2 2 0 0 1 3 0l1 1a2 2 0 0 1 0 3L9 19z"/><path d="m14 6 4 4"/>'),
  close: icon('<path d="M18 6 6 18M6 6l12 12"/>'), down: icon('<path d="m6 9 6 6 6-6"/>'),
  pages: icon('<path d="M8 3h9l3 3v11H8z"/><path d="M5 7v14h11"/>'), send: icon('<path d="M12 19V5M5 12l7-7 7 7"/>'),
  highlighter: icon('<path d="m9 11-5 5v4h6l3-3"/><path d="m21 9-8 8-6-6 8-8z"/>'),
  eraser: icon('<path d="m4 13 9-9a2 2 0 0 1 3 0l4 4a2 2 0 0 1 0 3l-9 9H7l-3-3a3 3 0 0 1 0-4Z"/><path d="m9 8 7 7M11 20h10"/>'),
  lasso: icon('<path d="M12 4c5 0 9 2.500 9 6s-4 6-9 6-9-2.500-9-6 4-6 9-6Z" stroke-dasharray="3.500 3"/><path d="M7 15c-2 1-2 4 1 4s3 2 1 3"/>'),
  answer: icon('<ellipse cx="12" cy="12" rx="9.500" ry="7"/><path d="m8.500 12 2.500 2.500 4.500-5"/>'),
  shapes: icon('<circle cx="8.500" cy="15.500" r="5.500"/><path d="M11 9V3h10v10h-6"/>'),
  undo: icon('<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>'), redo: icon('<path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>'),
  finger: icon('<path d="M9 13V5a2 2 0 0 1 4 0v6l5 1.500c2 .6 2.500 2 2 4L19 21H10l-5-6c-1-1.500 1-3 2.500-2z"/>'),
  hand: icon('<path d="M8 13V5a2 2 0 0 1 4 0v7M12 11V3a2 2 0 0 1 4 0v9M16 11V5a2 2 0 0 1 4 0v10c0 4-3 7-7 7h-1c-2 0-4-1-5-3l-4-6a2 2 0 0 1 3-2l2 2"/>'),
  left: icon('<path d="m15 6-6 6 6 6"/>'), right: icon('<path d="m9 6 6 6-6 6"/>'), plus: icon('<path d="M12 5v14M5 12h14"/>'),
  paper: icon('<path d="M4 4h16v16H4zM4 9.300h16M4 14.600h16M9.300 4v16M14.600 4v16"/>'),
  remove: icon('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>'), copy: icon('<path d="M9 9h11v11H9z"/><path d="M5 15H4V4h11v1"/>'),
  pin: icon('<path d="M9 3h6l-1 6 4 4H6l4-4zM12 13v8"/>'),
  ruler: icon('<path d="M3 15 15 3l6 6L9 21zM7 11l2 2M10 8l3 3M13 5l2 2"/>'), axes: icon('<path d="M5 3v16h16M2 6l3-3 3 3M18 16l3 3-3 3"/>'),
} as const;
