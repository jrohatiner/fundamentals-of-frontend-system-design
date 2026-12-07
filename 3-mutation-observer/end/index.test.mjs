import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  launchHeadlessChrome,
  startStaticServer,
  waitForCondition,
} from "../../tests/cdp-harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

test("delegates MutationObserver to #list across pagination and converts heading commands only inside editable card content", async (t) => {
  const { baseUrl } = await startStaticServer(REPO_ROOT, { t });
  const chrome = await launchHeadlessChrome({
    profilePrefix: "mutation-observer-test-",
    t,
  });

  await chrome.send("Page.enable");
  await chrome.send("Runtime.enable");

  // Instrument MutationObserver before page scripts execute.
  await chrome.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `
            (() => {
                const NativeMutationObserver = window.MutationObserver;
                const nativeFocus = HTMLElement.prototype.focus;
                window.__observerStats = {
                    instances: 0,
                    observeCalls: [],
                };
                window.__focusedElements = [];

                HTMLElement.prototype.focus = function (...args) {
                    window.__focusedElements.push(this);
                    return nativeFocus.apply(this, args);
                };

                window.MutationObserver = class extends NativeMutationObserver {
                    constructor(callback) {
                        super(callback);
                        window.__observerStats.instances += 1;
                    }
                    observe(target, options) {
                        window.__observerStats.observeCalls.push({
                            id: target?.id ?? null,
                            tagName: target?.tagName ?? null,
                            className: target?.className ?? null,
                            options: options ? { ...options } : null,
                        });
                        return super.observe(target, options);
                    }
                };
            })();
        `,
  });

  await chrome.send("Page.navigate", {
    url: `${baseUrl}/3-mutation-observer/end/index.html`,
  });

  // Wait for initial page (10 cards) to load via IntersectionObserver.
  await waitForCondition(
    chrome.evaluate,
    `document.querySelectorAll('#list .card').length === 10`,
  );

  let stats = await chrome.evaluate(`window.__observerStats`);
  assert.equal(
    stats.instances,
    1,
    "Expected exactly one MutationObserver instance",
  );
  assert.equal(
    stats.observeCalls.length,
    1,
    "Expected a single observe() registration at initialization",
  );
  assert.equal(
    stats.observeCalls[0].id,
    "list",
    "Expected MutationObserver to observe #list",
  );
  assert.deepEqual(stats.observeCalls[0].options, {
    characterData: true,
    subtree: true,
  });

  // Trigger second pagination cycle (20 cards total).
  await chrome.evaluate(`
        document.getElementById('bottom-observer').scrollIntoView();
    `);
  await waitForCondition(
    chrome.evaluate,
    `document.querySelectorAll('#list .card').length === 20`,
  );

  // Trigger third pagination cycle (30 cards total).
  await chrome.evaluate(`
        document.getElementById('bottom-observer').scrollIntoView();
    `);
  await waitForCondition(
    chrome.evaluate,
    `document.querySelectorAll('#list .card').length === 30`,
  );

  stats = await chrome.evaluate(`window.__observerStats`);
  assert.equal(
    stats.instances,
    1,
    "Expected MutationObserver instance count to remain 1 across pagination cycles",
  );
  assert.equal(
    stats.observeCalls.length,
    1,
    "Expected observe() registration count to remain 1 across 3 pagination cycles (30 cards)",
  );

  // Verify /h1, /h2, and /h3 commands across initial and dynamically paginated cards, including real typing.
  // 1) Simulate real user typing inside Card 0 (initial batch): clear existing text to '/', then type 'h1'.
  await chrome.evaluate(`
        (() => {
            const content = document.querySelectorAll('#list .card .card__body__content')[0];
            content.focus();
            content.firstChild.data = '/';
            const range = document.createRange();
            range.setStart(content.firstChild, 1);
            range.collapse(true);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
        })();
    `);
  await chrome.send("Input.insertText", { text: "h" });
  await chrome.send("Input.insertText", { text: "1" });

  await waitForCondition(
    chrome.evaluate,
    `Boolean(document.querySelectorAll('#list .card .card__body__content')[0].querySelector('h1'))`,
  );

  const card0Heading = await chrome.evaluate(`
        (() => {
            const content = document.querySelectorAll('#list .card .card__body__content')[0];
            const heading = content.querySelector('h1');
            return {
                tagName: heading?.tagName,
                textContent: heading?.textContent,
                contentEditable: heading?.getAttribute('contenteditable'),
                focusCalledOnHeading: window.__focusedElements.at(-1) === heading,
            };
        })()
    `);
  assert.deepEqual(card0Heading, {
    tagName: "H1",
    textContent: "",
    contentEditable: "true",
    focusCalledOnHeading: true,
  });

  // 2) Verify /h2 on a paginated Page 1 card (Card 12) and /h3 inside a nested line container on Page 2 (Card 25).
  const paginatedHeadings = await chrome.evaluate(`
        new Promise((resolve) => {
            const contents = document.querySelectorAll('#list .card .card__body__content');
            contents[12].firstChild.data = '/h';
            contents[12].firstChild.data = '/h2';

            const nestedLine = document.createElement('div');
            const nestedText = document.createTextNode('draft');
            nestedLine.appendChild(nestedText);
            contents[25].appendChild(nestedLine);
            nestedText.data = '/h3';

            queueMicrotask(() => {
                const h2 = contents[12].querySelector('h2');
                const h3 = contents[25].querySelector('div > h3');
                resolve({
                    h2Count: contents[12].querySelectorAll('h2').length,
                    h2Tag: h2?.tagName ?? null,
                    h2Text: h2?.textContent ?? null,
                    h3Tag: h3?.tagName ?? null,
                    h3Text: h3?.textContent ?? null,
                    focusCalledOnH2: window.__focusedElements.includes(h2),
                    lastFocusedIsH3: window.__focusedElements.at(-1) === h3,
                });
            });
        })
    `);
  assert.deepEqual(paginatedHeadings, {
    h2Count: 1,
    h2Tag: "H2",
    h2Text: "",
    h3Tag: "H3",
    h3Text: "",
    focusCalledOnH2: true,
    lastFocusedIsH3: true,
  });

  // 3) Verify characterData mutations outside editable card content are ignored.
  const nonEditableCheck = await chrome.evaluate(`
        new Promise((resolve) => {
            const card = document.querySelectorAll('#list .card')[1];
            const title = card.querySelector('.card__title');
            title.firstChild.data = '/h1';

            const lockedContent = document.querySelectorAll('#list .card .card__body__content')[2];
            lockedContent.setAttribute('contenteditable', 'false');
            lockedContent.firstChild.data = '/h2';

            const nonEditableChild = document.createElement('span');
            nonEditableChild.setAttribute('contenteditable', 'false');
            const nonEditableChildText = document.createTextNode('badge');
            nonEditableChild.appendChild(nonEditableChildText);
            document.querySelectorAll('#list .card .card__body__content')[3].appendChild(nonEditableChild);
            nonEditableChildText.data = '/h1';

            const strayListText = document.createTextNode('placeholder');
            document.getElementById('list').appendChild(strayListText);
            strayListText.data = '/h3';

            queueMicrotask(() => {
                resolve({
                    titleNestedH1: Boolean(title.querySelector('h1')),
                    titleText: title.textContent,
                    lockedNestedH2: Boolean(lockedContent.querySelector('h2')),
                    lockedText: lockedContent.textContent,
                    nonEditableChildH1: Boolean(nonEditableChild.querySelector('h1')),
                    nonEditableChildText: nonEditableChild.textContent,
                    strayStillTextNode: strayListText.parentNode?.id === 'list',
                });
            });
        })
    `);
  assert.deepEqual(nonEditableCheck, {
    titleNestedH1: false,
    titleText: "/h1",
    lockedNestedH2: false,
    lockedText: "/h2",
    nonEditableChildH1: false,
    nonEditableChildText: "/h1",
    strayStillTextNode: true,
  });
});

test("matches heading command prefixes with or without trailing text, preserves content, renders CSS placeholders, and places caret inside heading", async (t) => {
  const { baseUrl } = await startStaticServer(REPO_ROOT, { t });
  const chrome = await launchHeadlessChrome({
    profilePrefix: "mutation-observer-test-",
    t,
  });

  await chrome.send("Page.enable");
  await chrome.send("Runtime.enable");

  await chrome.send("Page.navigate", {
    url: `${baseUrl}/3-mutation-observer/end/index.html`,
  });

  await waitForCondition(
    chrome.evaluate,
    `document.querySelectorAll('#list .card').length === 10`,
  );

  // 1) Primary journey: /h1, /h2, /h3 with trailing text (space separator, nbsp, extra spaces, no space, multiline)
  const trailingTextResults = await chrome.evaluate(`
        new Promise((resolve) => {
            const contents = document.querySelectorAll('#list .card .card__body__content');
            contents[0].firstChild.data = '/h1 Project Overview';
            contents[1].firstChild.data = '/h2\\u00a0Architecture & Design';
            contents[2].firstChild.data = '/h3  Indented Note';
            contents[3].firstChild.data = '/h2Quick Summary';
            contents[4].firstChild.data = '/h3 Line One\\nLine Two';

            queueMicrotask(() => {
                const h1 = contents[0].querySelector('h1');
                const h2Nbsp = contents[1].querySelector('h2');
                const h3Indented = contents[2].querySelector('h3');
                const h2NoSpace = contents[3].querySelector('h2');
                const h3Multiline = contents[4].querySelector('h3');

                resolve({
                    h1Text: h1?.textContent,
                    h1BeforeContent: h1 ? getComputedStyle(h1, '::before').content : null,
                    h2NbspText: h2Nbsp?.textContent,
                    h3IndentedText: h3Indented?.textContent,
                    h2NoSpaceText: h2NoSpace?.textContent,
                    h3MultilineText: h3Multiline?.textContent,
                });
            });
        })
    `);

  assert.deepEqual(trailingTextResults, {
    h1Text: "Project Overview",
    h1BeforeContent: "none",
    h2NbspText: "Architecture & Design",
    h3IndentedText: " Indented Note",
    h2NoSpaceText: "Quick Summary",
    h3MultilineText: "Line One\nLine Two",
  });

  // 2) Real user typing at start of existing card content ("Learning to use Intersection Observer")
  //    and continuing to type at the end of the preserved text.
  await chrome.evaluate(`
        (() => {
            const content = document.querySelectorAll('#list .card .card__body__content')[5];
            content.firstChild.data = ' Project Overview';
            content.focus();
            const range = document.createRange();
            range.setStart(content.firstChild, 0);
            range.collapse(true);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
        })();
    `);
  await chrome.send("Input.insertText", { text: "/" });
  await chrome.send("Input.insertText", { text: "h" });
  await chrome.send("Input.insertText", { text: "1" });

  await waitForCondition(
    chrome.evaluate,
    `Boolean(document.querySelectorAll('#list .card .card__body__content')[5].querySelector('h1'))`,
  );

  const caretAfterTrailingConversion = await chrome.evaluate(`
        (() => {
            const content = document.querySelectorAll('#list .card .card__body__content')[5];
            const h1 = content.querySelector('h1');
            const selection = window.getSelection();
            return {
                textContent: h1?.textContent,
                selectionInsideH1: Boolean(h1 && selection && h1.contains(selection.anchorNode)),
                isCollapsed: selection?.isCollapsed,
                anchorOffset: selection?.anchorOffset,
                activeContainsH1: Boolean(document.activeElement?.contains(h1)),
            };
        })()
    `);

  assert.deepEqual(caretAfterTrailingConversion, {
    textContent: "Project Overview",
    selectionInsideH1: true,
    isCollapsed: true,
    anchorOffset: "Project Overview".length,
    activeContainsH1: true,
  });

  // Typing additional text appends at the end of "Project Overview"
  await chrome.send("Input.insertText", { text: "!" });
  const appendedText = await chrome.evaluate(`
        document.querySelectorAll('#list .card .card__body__content')[5].querySelector('h1')?.textContent
    `);
  assert.equal(appendedText, "Project Overview!");

  // 3) Secondary journey: empty /h1, /h2, /h3 have empty textContent, zero child text nodes,
  //    data-placeholder attribute, and visual CSS ::before pseudo-element placeholder.
  const emptyHeadingResults = await chrome.evaluate(`
        new Promise((resolve) => {
            const contents = document.querySelectorAll('#list .card .card__body__content');
            contents[6].firstChild.data = '/h1';
            contents[7].firstChild.data = '/h2 ';
            contents[8].firstChild.data = '/h3';

            queueMicrotask(() => {
                const h1 = contents[6].querySelector('h1');
                const h2 = contents[7].querySelector('h2');
                const h3 = contents[8].querySelector('h3');
                const selection = window.getSelection();

                resolve({
                    h1: {
                        textContent: h1?.textContent,
                        childNodesLength: h1?.childNodes.length,
                        placeholderAttr: h1?.getAttribute('data-placeholder'),
                        beforeContent: h1 ? getComputedStyle(h1, '::before').content : null,
                    },
                    h2: {
                        textContent: h2?.textContent,
                        childNodesLength: h2?.childNodes.length,
                        placeholderAttr: h2?.getAttribute('data-placeholder'),
                        beforeContent: h2 ? getComputedStyle(h2, '::before').content : null,
                    },
                    h3: {
                        textContent: h3?.textContent,
                        childNodesLength: h3?.childNodes.length,
                        placeholderAttr: h3?.getAttribute('data-placeholder'),
                        beforeContent: h3 ? getComputedStyle(h3, '::before').content : null,
                    },
                    selectionInsideLastEmpty: Boolean(h3 && selection && (selection.anchorNode === h3 || h3.contains(selection.anchorNode))),
                });
            });
        })
    `);

  assert.deepEqual(emptyHeadingResults, {
    h1: {
      textContent: "",
      childNodesLength: 0,
      placeholderAttr: "Heading 1",
      beforeContent: '"Heading 1"',
    },
    h2: {
      textContent: "",
      childNodesLength: 0,
      placeholderAttr: "Heading 2",
      beforeContent: '"Heading 2"',
    },
    h3: {
      textContent: "",
      childNodesLength: 0,
      placeholderAttr: "Heading 3",
      beforeContent: '"Heading 3"',
    },
    selectionInsideLastEmpty: true,
  });

  // Typing into the newly focused empty h3 inserts only the user's text (no dummy characters) and hides ::before
  await chrome.send("Input.insertText", { text: "Clean Heading" });
  const typedIntoEmpty = await chrome.evaluate(`
        (() => {
            const h3 = document.querySelectorAll('#list .card .card__body__content')[8].querySelector('h3');
            return {
                textContent: h3?.textContent,
                beforeContent: h3 ? getComputedStyle(h3, '::before').content : null,
            };
        })()
    `);
  assert.deepEqual(typedIntoEmpty, {
    textContent: "Clean Heading",
    beforeContent: "none",
  });

  // 4) Unsupported commands (/h4, /h0, /h10, /heading, mid-line /h1) remain unconverted text nodes
  const unsupportedResults = await chrome.evaluate(`
        new Promise((resolve) => {
            const content = document.querySelectorAll('#list .card .card__body__content')[9];
            const samples = ['/h4 Subheading', '/h0 Invalid', '/h10 Ten', '/heading', 'Intro /h1 Title'];
            content.textContent = '';
            const nodes = samples.map((sample) => {
                const line = document.createElement('div');
                const text = document.createTextNode('init');
                line.appendChild(text);
                content.appendChild(line);
                text.data = sample;
                return line;
            });

            queueMicrotask(() => {
                resolve({
                    headingsCreated: content.querySelectorAll('h1, h2, h3, h4').length,
                    texts: nodes.map((line) => line.textContent),
                });
            });
        })
    `);

  assert.deepEqual(unsupportedResults, {
    headingsCreated: 0,
    texts: [
      "/h4 Subheading",
      "/h0 Invalid",
      "/h10 Ten",
      "/heading",
      "Intro /h1 Title",
    ],
  });
});
