# Changelog

All notable changes to the `0.x` release line are documented in this file.
The changes of the newer major versions are documented in the [changelog of the `main` branch](https://github.com/asciidoctor/asciidoctor-kroki/blob/main/CHANGELOG.md).

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

The npm package and the Ruby gem share the same version and are released together.
Until npm package 0.18.2 and Ruby gem 0.10.2, they had their own version, and their changes are listed in the [GitHub releases](https://github.com/asciidoctor/asciidoctor-kroki/releases).

## [Unreleased]

## [0.19.0] - 2026-12-03

### Added

- Add support for [GoAT](https://github.com/blampe/goat) (`goat`) and [Lini](https://lini.rs) (`lini`) diagrams. Lini requires Kroki 0.34.0 or later (Ruby and JavaScript/Node.js).

### Changed

- Diagram options are sent to the Kroki server as query parameters only, with GET and with POST requests. The `Kroki-Diagram-Options-*` request headers are no longer sent, since a custom header makes a browser send a CORS preflight request that the Kroki server has to allow. A POST request sends the diagram source as `text/plain` to `<server>/<type>/<format>?<options>` (Ruby and JavaScript/Node.js) ([#559](https://github.com/asciidoctor/asciidoctor-kroki/issues/559)).
- The Ruby gem takes the version of the npm package, so its version goes from 0.10.2 straight to this one.

### Fixed

- JavaScript/Node.js: the diagram options of a POST request are sent to the Kroki server. They were lost, because the request headers that carried them were never sent ([#559](https://github.com/asciidoctor/asciidoctor-kroki/issues/559)).
- Ruby: redirect `png` to `svg` for `bpmn`, `bytefield`, `d2`, `dbml`, `excalidraw`, `goat`, `lini` and `pikchr` diagrams, which Kroki can only render as SVG, when `kroki-default-format` is set to `png`. The URL was rejected by Kroki with a 400 error.
