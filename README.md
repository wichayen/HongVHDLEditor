# HongVHDLEditor

A Notepad++-style editor for **VHDL, Verilog and SystemVerilog** on Windows. WaveDrom and Mermaid
diagrams written in comments are drawn below the comment, and WaveDrom diagrams are edited by
dragging edges, with the timing editor of
[WavedromEditor](https://github.com/wichayen/WavedromEditor).

It is one `.exe` of about 3 MB. It needs Windows 10 or 11 with Edge or Chrome, and no installer.

## Build

Needs Node.js and git. The C# compiler comes with Windows.

```powershell
npm install
```

```powershell
npm run build
```

```powershell
npm run exe
```

This makes `HongVHDLEditor.exe` in the repo folder. Copy it anywhere. To open files by
double-click, use **Open with** on a `.vhd`, `.v` or `.sv` file in Explorer and choose the `.exe`.

```powershell
.\HongVHDLEditor.exe examples\uart_tx.vhd examples\axis_reg.sv
```

`-n120 file.vhd` opens at line 120, as in Notepad++. A second start opens its files as tabs in the
window which is already open.

## Diagrams in comments

Write WaveJSON in documentation comments, `--!` in VHDL and `//!` in Verilog. This is the
[format of TerosHDL](https://terostechnology.github.io/terosHDLdoc/docs/guides/documenter/wavedrom/),
which reads diagrams at the head of the file only; this editor draws them anywhere.

```vhdl
--! { signal: [
--!   { name: "clk", wave: "p..." },
--!   { name: "en",  wave: "01.0" }
--! ] }
```

Mermaid needs a fence, which TerosHDL does not describe:

```systemverilog
//! ```mermaid
//! stateDiagram-v2
//!   IDLE --> RUN : start
//! ```
```

In these comments only the picture shows. Move the cursor into it with the arrow keys, or press
*Source* on the picture, and the code is back, with the picture below it, until the cursor leaves.

Plain comments (`--`, `//`, `/* */`) work too, with a ` ```wavedrom ` or ` ```mermaid ` fence. There the
source stays in view and the picture is drawn below it.

| To do this | Do this |
|---|---|
| Insert a diagram | *Diagram* menu, Ctrl+Alt+W (WaveDrom) or Ctrl+Alt+M (Mermaid) |
| Edit a WaveDrom diagram | Double-click it, or Ctrl+E with the cursor in its comment |
| Put the edited diagram back | *Apply*; Ctrl+S also saves the file |
| Show the source or only the picture | *Source* on the diagram, or *Diagram > Show / Hide the source of all diagrams* |
| Copy a diagram as a picture | *Copy* on the diagram |

Mermaid diagrams are display only: edit their text and the picture follows.

## Editor

| To do this | Keys |
|---|---|
| Comment lines / block | Ctrl+Q / Ctrl+Shift+Q |
| Duplicate / delete / move line | Ctrl+D / Ctrl+L / Ctrl+Shift+Up, Down |
| Upper / lower case | Ctrl+Shift+U / Ctrl+U |
| Align `:` `<=` `=>` `:=` `=` and comments of the selected lines | Ctrl+Shift+A |
| Select a column | Alt+drag, or Alt+Shift+Up, Down |
| Column editor: text or numbers at every cursor | Alt+C |
| Copy the entity or module as an instance | Ctrl+Shift+I |
| Find / replace / find in files | Ctrl+F / Ctrl+H / Ctrl+Shift+F |
| Go to line / matching bracket | Ctrl+G / Ctrl+B |
| Bookmark / next / previous | Ctrl+F2 / F2 / Shift+F2 |
| Fold all / unfold all | Alt+0 / Alt+Shift+0 |
| Next tab / close / reopen | Ctrl+Tab / Ctrl+W / Ctrl+Shift+T |

- **Function list:** entities, architectures, modules, processes, functions and instances.
- **Tab key** types a tab, 4 wide. *View > Indent with* changes it to spaces or another width.
- **Folder as workspace**, completion with snippets, word wrap, light and dark theme.
- **Encodings:** UTF-8 with or without BOM, UTF-16, Windows-874 (Thai) and a few more. A file keeps
  its encoding and line ends. If a character does not fit, the editor asks before it changes anything.
- **Session:** open tabs and unsaved text come back at the next start, from
  `%APPDATA%\HongVHDLEditor`.
- **Changes by other programs** are loaded, or reported when there is unsaved work.

## Limits

- No syntax check: it does not compile or lint.
- Replace works in one file at a time; *Find in files* only finds.
- A file dropped on the window opens as a copy, because the browser does not tell its path.
- *Find in files* reads what is on disk, not unsaved text.

## Development

| Path | Content |
|---|---|
| `src/` | The page: `app.ts` (tabs, menus, session), `editor.ts` (commands), `language.ts`, `scan.ts` (structure), `blocks.ts` and `diagrams.ts` (diagrams), `timing.ts` |
| `launcher/` | `Launcher.cs`: file access and the window; `build.ps1` |
| `tests/` | `npm test` |

To try local changes of the timing editor, run this, then build:

```powershell
npm link ..\WavedromEditor
```

The program listens on `127.0.0.1` only, answers only its own page, and that page runs no scripts
from files or diagrams.

## Licence

MIT. Uses CodeMirror, WaveDrom, JSON5 and Mermaid (all MIT).
