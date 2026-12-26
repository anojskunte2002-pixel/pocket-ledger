# The Study Journal (CFA reading tracker)

A small offline web app for the iPad. You import a CFA curriculum PDF (or a CollaNote `.cnote` export) once. The app splits it into

**Subject → Learning Module → Section → Sub-section → Paragraphs · Examples · Knowledge Checks · Exhibits · Practice Questions**

Then you read one item at a time, highlight with your finger or Apple Pencil, and tick each item off.

It needs no login, no server and no AI. Your books and progress stay in the iPad's own storage. It keeps working when you're offline and doesn't depend on any Claude account.

## Status

| Part | State |
|---|---|
| Importer (PDF/.cnote → topic tree with counts) | Done, tested on Quant 2025 L2 (7 modules, 586 paras, 38 examples, 15 checks, 139 exhibits, 114 questions) |
| Library, module checklist, progress bars | Done |
| Reader (cut-outs of the real page), highlighter, Space = done & next, solutions for practice questions | Done |
| My Highlights page per module | Done |
| Reading timer (counts minutes while the reader is open, per subject) | Done |
| Backup / restore file (includes videos and daily logs) | Done |
| Today page: reading / practice minutes, questions attempted and correct, daily note, what you covered | Done |
| Video log (Ashwin Bajaj lessons: subject, module or topic, lesson, minutes) | Done |
| Calendar: month view, totals, streak, questions %, time by subject | Done |
| "Open my notes" link to your OneNote page, per module | Done |
| Background moods (8 animated + Paper) | Done |
| Progress tab: exam countdown, on-track forecast, progress vs plan, weekly hours, 10 subjects, study-time heatmap, accuracy, reading speed (animated) | Done |
| Export (CSV): Study log, Checklist, Modules, Videos (Numbers / Excel / Notion) | Done |
| Edit mode (join / split items; kept after re-import; undo) | Done |
| One-step updates in a-Shell (`serve.py` installs a newer zip by itself) | Done |
| Import from a-Shell's folder (no iPad file picker) | Done |
| Search across all books (exact words, phrases in quotes, word endings) | Done |
| OneNote links per subject, module and part; "My notes" button in the reader | Done |
| Import all new books in one go; subjects listed in curriculum order | Done |
| a-Shell starts the server by itself when opened (via `~/Documents/.profile`) | Done |
| Pen (4 colours), eraser, undo, and a lined writing space under each item | Done |
| Fast start: the app opens from the iPad's own copy (never waits for a-Shell); updates install in the background and reload at a quiet moment | Done |
| New books in a-Shell's folder import by themselves; drag and drop from Files | Done |
| Whole-page reading: the real book page with a box round the paragraph; the box moves on as you tick items off | Done |
| ChatGPT buttons: open ChatGPT from any screen, or with the current paragraph and an "explain this" question |  Done |
| Copy a paragraph's text (all or chosen lines, optionally with the solution or an "explain this" question) to paste into ChatGPT | Done |
| Book view: scroll a whole subject or module as the book, with every highlight, pen mark, ✓ and note on the pages; mark and write right there | Done |
| Save as PDF: the book pages with your highlights and pen marks drawn on, and your writing spaces as lined pages (made on the iPad, offline) | Done |
| Question book: tag questions (or any item) Got it wrong / Tricky / Tough / Revisit; see them with case and solution; PDF with answers at the back | Done |

## Use it on the iPad

The app has to be served over HTTPS once so Safari can install it. After that it works offline.

1. Create a free GitHub account of your own and a new **public** repository, for example `study-journal`.
   - Only the app's code goes there. **Never upload CFA PDFs**, since they're licensed for your use only.
   - `.gitignore` blocks `*.pdf` and `*.cnote` as a safety net.
2. Upload everything in this folder except `node_modules/`. On GitHub: **Add file → Upload files**.
3. Go to the repository's **Settings → Pages**, choose "Deploy from a branch", pick `main` and `/ (root)`, then save.
4. After a minute, open `https://<your-name>.github.io/study-journal/` in Safari on the iPad.
5. Tap **Share → Add to Home Screen**. From now on, open the app from that icon. Home-screen apps keep their storage much more reliably than ordinary Safari tabs.
6. Tap **Import a book** and pick the PDF or `.cnote` from Files. A 380-page book takes a few seconds.

### Or run it on the iPad itself with a-Shell (no website)

1. Put `study-journal-ipad.zip` (made by `node tools/flat.mjs`) in *Files → On My iPad → a-Shell* and tap it to unzip.
2. In a-Shell: `cd study-journal` then `python3 serve.py`.
3. In Safari open `http://localhost:8000`, then *Share → Add to Home Screen*.
4. After that first visit the Home Screen app opens without a-Shell. Run a-Shell again only to install an update.
   Always use port 8000: your data belongs to that address.

## Daily use

- **Library →** subject **→** module: every item has a checkbox. Tap the box to tick without reading, or tap the row to open it in the reader.
- **In the reader:**
  - You see the whole book page, with a blue box round the paragraph you're on. *Mark done & next* (or Space) ticks it and the box moves down to the next one. Paragraphs you've finished get a green ✓ in the margin; grey bars are ones still to do. Tap any paragraph on the page to jump the box there.
  - **💬 Ask ChatGPT** opens ChatGPT with this paragraph and a request to explain it (also copied, so you can paste if the question isn't filled in). The **💬 ChatGPT** button at the top of every screen just opens ChatGPT. ChatGPT can't be shown inside the app itself, because chatgpt.com doesn't let other sites embed it.
  - **📋 Copy** (or **C**) shows the paragraph's text. Tap *Copy*, or select a few lines first to copy only those. *Copy + "explain this"* adds a request to explain it simply, ready to paste into ChatGPT. *Open ChatGPT* copies the same and opens ChatGPT; if the question isn't already filled in there, just paste. For practice questions, tick *Add the solution* to include it.
  - **📄 Whole page** in the tool bar switches to the older view that shows just the paragraph, cut out of the page. Tap it again to go back. The app remembers your choice.
  - **Space** or *Mark done & next* ticks the item and moves to the next unticked one.
  - **← / →** move around.
  - The tool bar under the title: **👆 Read · 🖍️ Highlight · ✏️ Pen · 🧽 Eraser · ↶ Undo · ✍️ Writing space**.
    - **Highlight** (or **H**): drag along lines. **Pen** (or **P**): write or underline on the page, in black, blue, red or green. **Eraser** (or **E**): rub over pen marks or highlights to remove them. **Undo** (or ⌘Z) brings back the last change.
    - **Writing space**: lined paper under the item, saved with that item. *+ More space* adds room (it also grows as you write near the bottom); *Clear writing* empties it.
    - With **Read** selected, an Apple Pencil still highlights on the page and writes in the writing space. Once the Pencil has been used, your palm and fingers only scroll.
  - **Esc** goes back to the list.
- **📖 Book view** (*Read as a book* on a subject, *Book view* on a module, **📖 Book** or **B** in the reader): the real book, page after page, with everything you've done on it: highlights, pen marks, ✓ for paragraphs you've finished, and a ✍️ button where a paragraph has writing (tap it to read or add to it).
  - Scroll like a normal book. The top bar shows which page you're on. Pick *Whole subject* or one module at the top right.
  - **⭐ Only my marked pages** hides every page you haven't highlighted, written on or made notes for: a quick revision run.
  - **Tap a paragraph** for a small menu: *Open in reader*, *✍️ Writing* (its writing space), *📋 Copy*, *💬 ChatGPT*, *✓ Done*. From the reader, **←📖** takes you back to the same place in the book.
  - **🖍️ Highlight, ✏️ Pen, 🧽 Eraser, ↶ Undo** work here too (Apple Pencil highlights by itself). What you add is saved with the paragraph it's on, so it shows in the reader as well. Marks outside any paragraph (exhibits, solutions) are saved with that page.
  - **⬇️ Save as PDF** makes a PDF of the pages you're looking at (whole subject, one module, or only your marked pages) with your highlights and pen marks drawn on them. Each writing space comes as a lined page right after its paragraph's page. Then *Save to Files*, or open it in GoodNotes, Notability or Books. It's made on the iPad (no internet, nothing uploaded). It's a copy of your book, so keep it for your own study.
- **🚩 Question book:** in the reader, tap **🚩 Revisit** at the top (or press **F**) and pick **❌ Got it wrong**, **🧩 Tricky**, **🔥 Tough** or **🔁 Revisit**. Works on practice questions, cases, knowledge checks, examples and paragraphs (also from the paragraph menu in the Book view).
  - Open it from the Library (*🚩 My question book*), or *🚩 Question book* on a subject or module page.
  - Each item is shown as it is in the book, with your highlights. Case questions have *Show the case*; practice questions have *Show solution*. Filter by tag at the top. Change a tag with the chips under it, or tap *✓ Revised: take it out* once you've got it (*Undo* is right there).
  - **⬇️ Save as PDF** makes a question book: each item with its tag (and its case first), and **all the answers at the back**, so you can try them again before checking.
  - The tags are in your backup file. Tagged items show their tag in the module list and in the Book view.
- **My highlights & writing** (on each module page) collects all your highlighted lines and pen notes as short cut-outs. Use it when writing notes in OneNote.
- **Today:** reading minutes fill in from the reader timer (type your own to override). Add practice minutes, questions attempted and correct, and a note. Log each video with its subject, module, lesson and minutes. Everything saves as you type.
- **Calendar:** each day shows its total time and a reading / video / practice bar. Tap a day to see or edit it.
- **OneNote:** on a module page tap *Link my OneNote page*. In OneNote use **⋯ → Copy Link to Page** and paste it. After that, *Open my notes* jumps to that page.
- **✦ Mood** (top right, also in Settings): pick a background — Paper, Nebula, Aurora, Galaxy, Warp, Star rain, Firefly forest, Neon veins or Glow shore. *Moving / Slow / Still* sets the animation; by default it dims and slows while you read. The page itself stays white so it's easy to read. Saved on this iPad only.
- **Edit splits** (module page): *Join ↓* merges an item with the one below. To split, open the item, tap *✂ Split*, then tap the line where the new item starts. *Undo last edit* is on the module page.
- **Progress:** pick your exam date and revision weeks. It shows days left, whether your last-7-day pace finishes reading in time, a progress-vs-plan chart, hours per week, all 10 subjects, when you study best, accuracy and reading speed. Tap or hover any chart for details.
- **Settings → Export (CSV):** four spreadsheet files (Numbers, Excel or Notion).
- **No typing in a-Shell:** the first run of `serve.py` adds two lines to `~/Documents/.profile`, which a-Shell runs every time it opens a window. From then on, opening a-Shell starts the server (and installs any newer zip). It skips starting a second copy if one is already running. Delete those two lines to turn it off.
- **Importing on the iPad** (three ways):
  1. **a-Shell's folder (recommended):** move the `.pdf` / `.cnote` files into *On My iPad › a-Shell* (or up to two folders inside it, e.g. `a-Shell/books/L2`). Open a-Shell, then switch straight to the app: new books are **imported by themselves** within a few seconds. (iOS pauses a-Shell soon after you leave it, so the app grabs them right away. If it says a-Shell isn't answering, put a-Shell and the app side by side and tap *Check again*.) A file that couldn't be imported isn't retried by itself; its *Import* button is still there.
  2. **Drag and drop:** open the Files app next to the Study Journal and drag the book onto it.
  3. **Import … from Files:** the iPad's file picker. It sometimes refuses files from iCloud or other apps; the app now tries three ways to read the file before giving up.
- **Search:** tap ⌕ Search (or press `/`). Every word must appear; use quotes for a phrase. Tap a result to open that paragraph.
- **OneNote:** on a subject's page, open *My OneNote notes* and paste each module's *Copy Link to Page* link (and the subject's *Copy Link to Section*). In the reader, 📓 opens the closest one: this part → this module → whole subject. ✎ next to it links a single part.
- **Updating in a-Shell:** save the new `study-journal-ipad.zip` into a-Shell's folder (choose *Replace*) and run `python3 ~/Documents/study-journal/serve.py` from anywhere. It installs the newest zip, restarts itself on the new code, and prints the books it found. If an old copy ever refuses to update, this one line always installs the newest zip and starts it:
  `python3 -c "import os,glob,zipfile;os.chdir(os.path.expanduser('~/Documents'));z=max(glob.glob('study-journal*.zip'),key=os.path.getmtime);print('Installing',z);zipfile.ZipFile(z).extractall();__file__=os.path.abspath('study-journal/serve.py');exec(open(__file__).read())"`
- **Settings → Save backup file** about once a week. Keep the file in iCloud Drive. *Restore* brings everything back on a new iPad.

## For whoever maintains this

There is no build step: it is plain HTML, CSS and JavaScript modules.

```
index.html, styles.css, sw.js, manifest.webmanifest
src/app.js        screens, reader, timer, backup
src/ink.js        highlighter, pen, eraser, undo, writing space
src/bookpdf.js    "Save as PDF" from the book view (loads vendor/pdf-lib only when used)
src/search.js     text search across all books
src/importer.js   PDF → tree. Runs in the browser and in Node
src/pdf.js        opens PDFs / .cnote zips, renders page cut-outs
src/db.js         IndexedDB storage
vendor/           pdf.js 4.10 (legacy build), fflate and pdf-lib 1.17 (all MIT/Apache), copied by tools/vendor.mjs
tools/            import-cli.mjs (check a book from the terminal), vendor.mjs, icons.cjs
```

**Run it locally:**

```
npm install
node tools/vendor.mjs                     # only after upgrading libraries
python3 -m http.server 8765               # then open http://localhost:8765
node tools/import-cli.mjs <book.pdf|.cnote>  # prints the tree and counts
```

### How the importer splits a book

It uses the PDF's own bookmarks for modules, sections and sub-sections. Then it reads every line's font, size and position:

| What it sees | What it makes |
|---|---|
| A line indented about 15pt from the margin, starting a sentence | A new **paragraph** |
| A sentence that starts at the margin right after a heading, or after an exhibit or box when the previous paragraph had ended | A new **paragraph** |
| Bulleted lists, numbered lists and equations | Kept with the paragraph that introduces them |
| `EXAMPLE n`, `KNOWLEDGE CHECK`, `QUESTION SET`, `LEARNING MODULE OVERVIEW`, `CODE:` | One item for the whole shaded box |
| `Exhibit n:` | One item for the figure or table |
| Practice Problems | "Case" vignettes and numbered **questions**; each question is linked to its answer in Solutions |
| Learning-outcome statements | Shown under section headings, not ticked |
| References | Skipped |

Item ids (for example `m3.s4.2.p1` = LM3, section 4, sub-section 2, paragraph 1) are what ticks and highlights are stored against. Re-importing the same book keeps them. Marks made in the book view outside any paragraph are stored under `<subject>/@p<page>` (page counted from 0).

## What we took from Open Notebook

[Open Notebook](https://github.com/lfnovo/open-notebook) (MIT) is a self-hosted NotebookLM: Python, FastAPI, Next.js and SurrealDB, built around AI models. None of its code can run on an iPad without a server, so we borrowed ideas, not code:

- **Taken:** notebooks of sources → subjects of books; text search across everything with filters per notebook → *Search*; quick search shortcut (⌘K) → `/` or ⌘K.
- **Left out on purpose (needs AI keys and a server):** chat with your sources, "Ask" answers with citations, vector search, AI notes and insights (transformations), podcast generation, the REST API and MCP server.
- **Not needed:** its own Markdown notes (notes live in OneNote, linked from every module), web/audio sources, multi-language UI, password protection.
