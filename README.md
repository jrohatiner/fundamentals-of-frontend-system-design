# Fundamentals of Frontend System Design

This repository contains the workshop exercises for the Frontend Masters course:
https://frontendmasters.com/workshops/systems-design/

## Prerequisites

- **Node.js** `>=18.18.0` (uses built-in Node.js modules only — no `npm install` is required to run the local server or test suite)
- A modern browser such as Chrome or Chromium

## Getting started

Start the local HTTP server from the repository root:

```bash
npm start
```

The command starts a static HTTP server on `127.0.0.1` and prints a clickable local URL (defaulting to port `3000`, or the next available localhost port if `3000` is in use). Open the printed URL in your browser to launch the curriculum hub, which links to every exercise's starter (`begin/`) and solution (`end/`) page over HTTP so browser ES module imports work without CORS errors.

To bind a specific port, set the `PORT` environment variable:

```bash
PORT=8080 npm start
```

## Running tests and validation

Run the automated test suite on a clean clone without installing packages:

```bash
npm test
```

For contributors running lint and format checks locally (matching CI):

```bash
npm ci
npm run validate
```

## Curriculum overview

All 12 workshop exercises live on `main` with a `begin/` starter directory and an `end/` solution directory:

| #   | Exercise                                                      | Directory                                                                            |
| --- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 1   | DOM                                                           | `1-dom/` (`begin/`, `end/`)                                                          |
| 2   | Intersection Observer                                         | `2-intersection-observer/` (`begin/`, `end/`)                                        |
| 3   | Mutation Observer                                             | `3-mutation-observer/` (`begin/`, `end/`)                                            |
| 4   | Resize Observer                                               | `4-resize-observer/` (`begin/`, `end/`)                                              |
| 5   | 5.1 Virtualisation: Skeleton                                  | `5-virtualisation/5-1-skeleton/` (`begin/`, `end/`)                                  |
| 6   | 5.2 Virtualisation: Observer Handling                         | `5-virtualisation/5-2-observer-handling/` (`begin/`, `end/`)                         |
| 7   | 5.3 Virtualisation: Property Model and Loading                | `5-virtualisation/5-3-property-model-and-loading/` (`begin/`, `end/`)                |
| 8   | 5.4 Virtualisation: Elements Pool and Recycling               | `5-virtualisation/5-4-elements-pool-and-recycling/` (`begin/`, `end/`)               |
| 9   | 5.4.1 Virtualisation: Elements Pool and Recycling Preparation | `5-virtualisation/5-4-1-elements-pool-and-recycling-preparation/` (`begin/`, `end/`) |
| 10  | 5.4.2 Virtualisation: Elements Pool and Recycling Rendering   | `5-virtualisation/5-4-2-elements-pool-and-recycling-rendering/` (`begin/`, `end/`)   |
| 11  | 5.5 Virtualisation: Top Observer                              | `5-virtualisation/5-5-top-observer/` (`begin/`, `end/`)                              |
| 12  | 5.6 Virtualisation: Scroll Preservation                       | `5-virtualisation/5-6-scroll-preservation/` (`begin/`, `end/`)                       |

Good luck!
