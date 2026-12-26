import type { OutlineChapter, OutlineHeading } from "@margent/protocol";

export interface OutlineFileNode {
  readonly kind: "file";
  readonly chapter: OutlineChapter;
  readonly index: number;
  readonly title: string;
  readonly path?: string;
  readonly fileName?: string;
  readonly dirPath: string;
  readonly headings: readonly OutlineHeading[];
  readonly forceExpandHeadings: boolean;
}

export interface OutlineFolderNode {
  readonly kind: "folder";
  readonly path: string;
  readonly name: string;
  readonly children: readonly OutlineTreeNode[];
  readonly fileCount: number;
  readonly containsCurrent: boolean;
}

export type OutlineTreeNode = OutlineFolderNode | OutlineFileNode;

export interface OutlineTreeResult {
  readonly nodes: readonly OutlineTreeNode[];
  readonly hasFolders: boolean;
  readonly hasPaths: boolean;
  readonly matchedFiles: number;
  readonly allFolderPaths: readonly string[];
}

interface FolderDraft {
  readonly path: string;
  readonly name: string;
  readonly children: (FolderDraft | OutlineFileNode)[];
  readonly subFolders: Map<string, FolderDraft>;
}

const AUTO_EXPAND_ALL_LIMIT = 12;

function splitPath(filePath: string): {
  readonly dirSegments: readonly string[];
  readonly fileName: string;
} {
  const segments = filePath.split("/").filter((segment) => segment.length > 0);
  if (segments.length === 0) {
    return { dirSegments: [], fileName: filePath };
  }
  return {
    dirSegments: segments.slice(0, -1),
    fileName: segments[segments.length - 1] ?? filePath,
  };
}

function finalizeFolder(
  draft: FolderDraft,
  currentId: string | undefined,
  allFolderPaths: string[],
): OutlineFolderNode {
  allFolderPaths.push(draft.path);
  const children: OutlineTreeNode[] = [];
  let fileCount = 0;
  let containsCurrent = false;
  for (const child of draft.children) {
    if ("kind" in child) {
      children.push(child);
      fileCount += 1;
      if (child.chapter.id === currentId) {
        containsCurrent = true;
      }
    } else {
      const folder = finalizeFolder(child, currentId, allFolderPaths);
      children.push(folder);
      fileCount += folder.fileCount;
      if (folder.containsCurrent) {
        containsCurrent = true;
      }
    }
  }
  return {
    kind: "folder",
    path: draft.path,
    name: draft.name,
    children,
    fileCount,
    containsCurrent,
  };
}

/**
 * Builds a folder-grouped outline tree from document chapters while preserving chapter order.
 * Chapters without relative paths stay at the root level as a flat chapter list.
 */
export function buildOutlineTree(
  chapters: readonly OutlineChapter[],
  currentId: string | undefined,
  query: string,
  untitledTitle: (index: number) => string,
): OutlineTreeResult {
  const needle = query.trim().toLowerCase();
  const hasPaths = chapters.some((chapter) => chapter.path !== undefined && chapter.path !== "");
  const hasFolders = chapters.some((chapter) => chapter.path?.includes("/") === true);

  const rootChildren: (FolderDraft | OutlineFileNode)[] = [];
  const rootFolders = new Map<string, FolderDraft>();
  let matchedFiles = 0;

  for (const [index, chapter] of chapters.entries()) {
    const title = chapter.title || untitledTitle(index);
    const headings = chapter.headings.filter(
      (heading) => chapter.showAllHeadings ?? heading.level <= 3,
    );
    const shown = headings[0]?.text === chapter.title ? headings.slice(1) : headings;
    const rawPath = chapter.path !== undefined && chapter.path !== "" ? chapter.path : undefined;

    let visibleHeadings: readonly OutlineHeading[] = shown;
    let forceExpandHeadings = false;
    if (needle !== "") {
      const titleMatches =
        title.toLowerCase().includes(needle) || chapter.group?.toLowerCase().includes(needle);
      const pathMatches = rawPath?.toLowerCase().includes(needle) ?? false;
      const matchingHeadings = shown.filter((heading) =>
        heading.text.toLowerCase().includes(needle),
      );
      if (!titleMatches && !pathMatches && matchingHeadings.length === 0) {
        continue;
      }
      visibleHeadings = titleMatches || pathMatches ? shown : matchingHeadings;
      forceExpandHeadings = matchingHeadings.length > 0;
    }

    matchedFiles += 1;
    const { dirSegments, fileName } =
      rawPath === undefined
        ? { dirSegments: [] as const, fileName: undefined }
        : splitPath(rawPath);

    const fileNode: OutlineFileNode = {
      kind: "file",
      chapter,
      index,
      title,
      ...(rawPath === undefined ? {} : { path: rawPath }),
      ...(fileName === undefined ? {} : { fileName }),
      dirPath: dirSegments.join("/"),
      headings: visibleHeadings,
      forceExpandHeadings,
    };

    if (!hasFolders || dirSegments.length === 0) {
      rootChildren.push(fileNode);
      continue;
    }

    let currentChildren = rootChildren;
    let currentMap = rootFolders;
    let prefix = "";
    for (const segment of dirSegments) {
      prefix = prefix === "" ? segment : `${prefix}/${segment}`;
      let folder = currentMap.get(segment);
      if (folder === undefined) {
        folder = {
          path: prefix,
          name: segment,
          children: [],
          subFolders: new Map(),
        };
        currentMap.set(segment, folder);
        currentChildren.push(folder);
      }
      currentChildren = folder.children;
      currentMap = folder.subFolders;
    }
    currentChildren.push(fileNode);
  }

  const allFolderPaths: string[] = [];
  const nodes: OutlineTreeNode[] = rootChildren.map((entry) =>
    "kind" in entry ? entry : finalizeFolder(entry, currentId, allFolderPaths),
  );

  return {
    nodes,
    hasFolders,
    hasPaths,
    matchedFiles,
    allFolderPaths,
  };
}

/**
 * Computes which folders start expanded: small sets expand all folders, while larger sets expand
 * the ancestor chain of the active file (and any sole top-level folder so the list is immediately
 * browsable).
 */
export function defaultExpandedFolders(
  tree: OutlineTreeResult,
  totalFiles: number,
): ReadonlySet<string> {
  if (!tree.hasFolders) return new Set();
  if (totalFiles <= AUTO_EXPAND_ALL_LIMIT) {
    return new Set(tree.allFolderPaths);
  }
  const expanded = new Set<string>();
  const visit = (nodes: readonly OutlineTreeNode[]): void => {
    for (const node of nodes) {
      if (node.kind !== "folder") continue;
      if (node.containsCurrent) {
        expanded.add(node.path);
      }
      visit(node.children);
    }
  };
  visit(tree.nodes);
  if (tree.nodes.length === 1 && tree.nodes[0]?.kind === "folder") {
    expanded.add(tree.nodes[0].path);
  }
  return expanded;
}
