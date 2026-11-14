# Changelog

All notable changes to this project are documented in this file. The format follows [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- The project is licensed under the Apache License 2.0.
- The service imports EPUB files, Markdown files, folders of Markdown files, plain-text files, and web pages by address into source versions with local copies of their images, and refuses DRM-protected EPUB files.
- The macOS application shows the library, imports files, folders, and web pages, and displays documents in a scrolling view with a table of contents, text sizes, and light, sepia, and dark themes.
- A document opens at the passage that was at the top of the view when it was last read, also after the application quits or the service restarts.
- The reader can mark a source, or a folder in the settings, as their own writing.
- The interface is available in English and Simplified Chinese.
- The view loads nothing from outside the application, and links to outside addresses open in the browser.
- A second Interleaf on the same library refuses to start and says which process holds it.
