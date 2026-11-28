# lk_FamilyTree

An offline GEDCOM viewer and editor for exploring and maintaining a family tree. It runs locally in your browser and uses a folder on your computer to store the working GEDCOM file and portraits.

## Getting started

1. Download and extract the ZIP from the GitHub Releases page.
2. Open `index.html` in Chrome or Edge. No installation or local server is required.
3. Create a project folder or open one that already contains a GEDCOM file.
4. To bring an existing tree into a project, choose **Импорт GEDCOM**. The editor copies the file into the project folder. Use **Сохранить** or **Ctrl+S** to write changes to the project copy.

The interface is in Russian. Family records and photos are processed locally.

## Features

- Browse a tree organized by generation. Search for people, pan, and zoom.
- Edit personal details, add relatives and partners, and manage family links.
- Filter the tree by direct ancestors, descendants, siblings, partners, or relatives who share a common ancestor.
- Attach portraits stored in the project's `photos` subfolder.
- Read the core records used by GEDCOM 5.5.1 and 7.0. Editing preserves unrelated source lines.

## Development

The app uses plain HTML, CSS, and JavaScript. Run the tests with Node.js:

```sh
node tests.cjs
```
