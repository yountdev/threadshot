import { Window } from "happy-dom";

const DOM_GLOBALS = ["window", "document", "NodeFilter"] as const;

type DomGlobalKey = (typeof DOM_GLOBALS)[number];

// DOMPurify reads Node.prototype.nodeName via Object.getOwnPropertyDescriptor.
// In happy-dom, Node.prototype.nodeName returns "" while subclasses override it,
// so dispatch by nodeType on this test Window's Node.prototype.
const patchNodeNameGetter = (win: Window) => {
  const elementNodeName = Object.getOwnPropertyDescriptor(
    win.Element.prototype,
    "nodeName"
  )?.get;
  const docTypeName = Object.getOwnPropertyDescriptor(
    win.DocumentType.prototype,
    "nodeName"
  )?.get;
  const processingInstructionName = Object.getOwnPropertyDescriptor(
    win.ProcessingInstruction.prototype,
    "nodeName"
  )?.get;

  Object.defineProperty(win.Node.prototype, "nodeName", {
    configurable: true,
    get() {
      switch (this.nodeType) {
        case 1:
          return elementNodeName ? elementNodeName.call(this) : "";
        case 3:
          return "#text";
        case 4:
          return "#cdata-section";
        case 7:
          return processingInstructionName
            ? processingInstructionName.call(this)
            : "";
        case 8:
          return "#comment";
        case 9:
          return "#document";
        case 10:
          return docTypeName ? docTypeName.call(this) : "";
        case 11:
          return "#document-fragment";
        default:
          return "";
      }
    },
  });
};

const nextInTree = (node: Node, root: Node): Node | null => {
  if (node.firstChild) {
    return node.firstChild;
  }
  let current: Node | null = node;
  while (current && current !== root) {
    if (current.nextSibling) {
      return current.nextSibling;
    }
    current = current.parentNode;
  }
  return null;
};

const prevInTree = (node: Node, root: Node): Node | null => {
  if (node === root) {
    return null;
  }
  if (node.previousSibling) {
    let current = node.previousSibling;
    while (current.lastChild) {
      current = current.lastChild;
    }
    return current;
  }
  return node.parentNode;
};

const matchesWhatToShow = (node: Node, whatToShow: number): boolean => {
  if (whatToShow === -1 || whatToShow === 0xffffffff) {
    return true;
  }
  const bit = 1 << (node.nodeType - 1);
  return (whatToShow & bit) !== 0;
};

// happy-dom's NodeIterator stops traversing siblings when the current node is
// removed during iteration (as DOMPurify does for disallowed elements).
// Implement the DOM Standard's pre-removal fallback to the preceding node.
const patchCreateNodeIterator = (win: Window) => {
  const patchedCreateNodeIterator = function createNodeIterator(
    root: Node,
    whatToShow = 0xffffffff,
    filter: NodeFilter | null = null
  ) {
    let started = false;
    let reference: Node | null = null;
    let fallback: Node | null = null;

    const accept = (node: Node) => {
      if (!matchesWhatToShow(node, whatToShow)) {
        return false;
      }
      if (!filter) {
        return true;
      }
      const result =
        typeof filter === "function"
          ? filter(node)
          : filter.acceptNode(node);
      return result === win.NodeFilter.FILTER_ACCEPT;
    };

    const nextNode = (): Node | null => {
      let candidate: Node | null;
      if (!started) {
        started = true;
        candidate = root;
      } else if (reference && (reference === root || root.contains(reference))) {
        candidate = nextInTree(reference, root);
      } else if (fallback && (fallback === root || root.contains(fallback))) {
        candidate = nextInTree(fallback, root);
      } else {
        return null;
      }

      while (candidate) {
        const beforeCandidate = prevInTree(candidate, root);
        if (accept(candidate)) {
          reference = candidate;
          fallback = beforeCandidate;
          return candidate;
        }
        candidate = nextInTree(candidate, root);
      }
      reference = null;
      fallback = null;
      return null;
    };

    return {
      root,
      whatToShow,
      filter,
      referenceNode: root,
      pointerBeforeReferenceNode: true,
      nextNode,
      previousNode: () => null,
      detach: () => {},
    } as unknown as NodeIterator;
  };
  win.document.createNodeIterator = patchedCreateNodeIterator;
  win.Document.prototype.createNodeIterator = patchedCreateNodeIterator;
};

export interface DomEnvironment {
  window: Window;
  cleanup: () => Promise<void>;
}

export const installDom = (): DomEnvironment => {
  const win = new Window();
  patchNodeNameGetter(win);
  patchCreateNodeIterator(win);

  const globals = globalThis as Record<string, unknown>;
  const previous = new Map<DomGlobalKey, { existed: boolean; value: unknown }>();
  for (const key of DOM_GLOBALS) {
    previous.set(key, {
      existed: Object.hasOwn(globals, key),
      value: globals[key],
    });
  }

  globals.window = win;
  globals.document = win.document;
  globals.NodeFilter = win.NodeFilter;

  let cleanedUp = false;
  const cleanup = async () => {
    if (cleanedUp) {
      return;
    }
    cleanedUp = true;
    for (const key of DOM_GLOBALS) {
      const saved = previous.get(key);
      if (saved?.existed) {
        globals[key] = saved.value;
      } else {
        delete globals[key];
      }
    }
    await win.happyDOM.close();
  };

  return { window: win, cleanup };
};

export const withDom = async <T>(
  run: (window: Window) => T | Promise<T>
): Promise<T> => {
  const { window, cleanup } = installDom();
  try {
    return await run(window);
  } finally {
    await cleanup();
  }
};
