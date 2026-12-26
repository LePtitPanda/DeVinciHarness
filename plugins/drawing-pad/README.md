# Drawing Pad

Full-screen handwriting pages for lessons and practice. Write your thinking and your
answer on one page, circle the answer, send it, and find every page again in **Pages**.

A Core plugin: enable it in **Settings → Core plugins**. The app supplies its code; its data
lives in `<learning data>/core-plugin-data/drawing-pad/`. `drawing-pad` is a reserved ID,
so a Community fork needs its own ID and folder.

## Using it

- **Draw** in a lesson's top bar opens the page of the question that is waiting, or a free
  page when none is. The bar at the top opens the question. A hidden understanding check
  stays hidden until you open it there.
- Three pens and a highlighter (tap again to change colour and thickness), an eraser that
  removes only the ink it touches (tap again to change its size), lasso
  (move, resize, recolour, copy, delete, mark as answer), ruler, graph axes, undo and redo.
  Hold still at the end of a stroke to turn it into a clean line, circle or box.
- **Pen, finger, mouse.** Fingers draw until a pen is first used. From then on they move the
  page, and a palm landing with the pen leaves no mark. The hand button switches this.
  Holding the button on the side of a pen erases.
  Two fingers, or Ctrl and the wheel, zoom. Right or middle drag moves the page.
- **Put on page**, in the question's bar, keeps the question on the page while you write. Drag its
  bar to move it and its corner to resize it. It is for you only: the AI never receives it.
- Any number of pages per question, each blank, lined, grid or dotted.
- Pages save by themselves. Editing one after sending marks it "Sent, then edited".

| Shortcut | Action |
| --- | --- |
| Ctrl/⌘ Shift D | Open or close the page |
| Ctrl/⌘ Z, Ctrl/⌘ Shift Z | Undo, redo |
| Ctrl/⌘ Shift E | Pen or eraser |
| Ctrl/⌘ Shift H | Finger draws or moves the page |

## What the AI receives

Pictures are dark ink on white in every theme. Each one carries a printed caption, because
some providers separate pictures from the text that labels them.

| Page | Sent as |
| --- | --- |
| Written question, answer circled | The circled ink as the answer, the rest as thinking |
| Written question, nothing circled | The whole page as the answer, with a note that it also holds the thinking |
| Multiple choice | The option you tapped as the answer, the ink as thinking |
| Practice problem | The whole page, with the loop drawn |
| Code and other custom questions | Added as thinking when you submit in the lesson's own editor |
| Free page, or a question already answered | A new message in the lesson |

An added page waits in this window only. Reload before submitting and you add it again.

If the lesson's model cannot see images, the Send window asks for one that can. Otherwise
the Vision model from Settings transcribes the page. It gets the question, the options and
recent lesson text, but no tool data, so no answer keys. Unreadable parts are marked
`[unclear]`, and you check and edit the text before it is sent.

## Data

`pages/<document>/doc.json` holds the question as shown, the lesson, the chosen option and
the sent state; each sheet is one JSON file beside it. `tools.json` holds the pens. Nothing
is stored until a page has ink, a choice or the question on it. Pages outlive their lesson: they stay readable
and editable but cannot be sent.

## Development

```sh
npm run sdk && npm install
npm run typecheck && npm test && npm run build
```

Unit tests cover ink geometry, storage, saving and submission routing. Check pointer input,
layout and real submissions in a running app.
