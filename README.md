# LaTeX Workspace for OpenChamber

Edit a LaTeX document next to your OpenChamber chat. Jump from a source line to the rendered page, or double-click a paragraph to get back to the code. Compilation runs on your Windows host. Overleaf is optional.

![Split view: Sync to PDF highlights the page location of the cursor line](docs/screenshots/split.png)

<table>
<tr>
<td width="55%"><img src="docs/screenshots/preview.png" alt="Preview mode with continuous pages"></td>
<td width="45%" valign="top"><img src="docs/screenshots/overleaf.png" alt="Overleaf sync panel"></td>
</tr>
<tr>
<td align="center">Preview shows the compiled pages as continuous paper.</td>
<td align="center">Overleaf sync opens as a panel below the editor.</td>
</tr>
</table>

## Install on Windows

Tested with Node.js 24, Python 3.11, a per-user MiKTeX installation and OpenChamber Web with the file editor and guest service APIs. Install Git, Node.js, Python and MiKTeX first. Check that MiKTeX includes pdfLaTeX, XeLaTeX and SyncTeX. Install the packages and fonts your documents need in MiKTeX Console.

Run in PowerShell on the machine hosting OpenChamber. Use a fresh folder outside your document projects.

~~~powershell
git clone https://github.com/rping0310/openchamber-latex-workspace.git latex-workspace
Set-Location latex-workspace
npm.cmd ci --ignore-scripts
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
npm.cmd run build
npm.cmd test
~~~

The smoke test compiles a two-page example, renders a PNG and checks both directions of SyncTeX. It does not sign in to Overleaf.

In OpenChamber, go to **Settings → Extensions**, add the local folder containing this package.json and grant its local service permission. Open a project in **Files**, then select a .tex file. To try the sample, copy [examples/main.tex](examples/main.tex) into an empty project. Run the build again after changing the editor source.

## Work with a document

| Action | Result |
| --- | --- |
| Code / Preview / Split | Switch between editing, continuous page scrolling and side-by-side panes. Drag the divider to resize. |
| Sync to PDF button | Scroll the PDF to the page of the cursor line and highlight it. |
| Ctrl + Enter or Ctrl + click in code | Highlight the corresponding PDF location without scrolling. |
| Double-click or double-tap the PDF | Select the matching source line. For a different included file, open the filename shown in the message. |
| Follow cursor | Follow the selected source line in Split. Off by default. |
| Full screen | Expand the editor when permitted. In a restricted frame use the host file panel's expand control. |
| Save | Save local source changes. |
| Auto preview | Save after a pause and update the cached preview. |
| Recompile | Rebuild and write the PDF next to the main document, replacing an existing PDF of the same name. |

Set **Main** to the project-relative root document for multi-file projects, or add a TeX root directive. Choose the engine explicitly if auto-detection selects the wrong one. SyncTeX locations can be approximate around macros, tables and page breaks. A failed compilation preserves the last successful preview. Check **Compile log**, fix the error and recompile before jumping.

## Optional Overleaf workflow

This is an independent extension using [overleaf-web-mcp](https://github.com/mhmdaskari/overleaf-web-mcp). Website changes can affect sign-in or synchronization. No separate OpenCode MCP configuration is needed for the editor.

1. Expand **Overleaf sync** and sign in on the host computer. Brave opens on that machine. Keep your browser profile and session cookies private.
2. Choose **Load projects**, select a project and use **Import to new folder**. Open the imported .tex file in Files.
3. Edit locally. Select the matching remote project and click **Review upload**. Verify the folder, destination and every file before using **Upload reviewed changes**.

Saving, previewing and recompiling never upload a document. Upload works on a folder and can overwrite remote files. It is an explicit, additive operation without tracked changes. Coordinate with collaborators before uploading. For a manually created folder, verify the selected project yourself. Keep unrelated files outside the upload folder. Git ignore rules are not an upload permission list.

## Host configuration and safety

- Set MIKTEX_BIN in the host environment to override the default per-user MiKTeX bin/x64 directory. Set OVERLEAF_BROWSER_PATH to override the standard Brave executable path.
- The optional integration stores cookies and its dedicated profile under the current Windows user's AppData/Roaming/overleaf-web-mcp folder. Protect that folder like a password.
- Only use trusted TeX sources and a trusted, authenticated host. The local service executes programs and accesses local files. Disabling shell escape and automatic package installation does not sandbox TeX. Keep the service on loopback.
- The source is licensed under [MIT](LICENSE). Dependencies retain their own licenses, including [PyMuPDF](https://pymupdf.readthedocs.io/en/latest/about.html) for PDF rendering. Review their terms before distributing a bundled application.
