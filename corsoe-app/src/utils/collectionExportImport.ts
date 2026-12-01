import { UserCollection } from '../types/index.ts';

export interface CollectionsExportFile {
  $schema?: string;
  version: number;
  appName: string;
  exportedAt: string;
  collectionCount: number;
  totalCoursesReferenced: number;
  collections: UserCollection[];
}

export interface ValidationResult {
  valid: boolean;
  collections: UserCollection[];
  error?: string;
  warnings?: string[];
  totalCoursesCount: number;
}

/**
 * Downloads a JavaScript object or string as a formatted JSON file.
 */
export function triggerFileDownload(content: string, filename: string): void {
  const blob = new Blob([content], { type: 'application/json;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Exports an array of user collections to a standardized JSON backup file.
 */
export function exportCollectionsToJSON(
  collections: UserCollection[],
  filename?: string
): void {
  const allCourseIds = new Set<string>();
  collections.forEach((col) => col.courseIds.forEach((id) => allCourseIds.add(id)));

  const exportPayload: CollectionsExportFile = {
    $schema: 'https://athenaeum.library/schemas/collections-v1.json',
    version: 1,
    appName: 'Athenaeum Course Library',
    exportedAt: new Date().toISOString(),
    collectionCount: collections.length,
    totalCoursesReferenced: allCourseIds.size,
    collections,
  };

  const jsonString = JSON.stringify(exportPayload, null, 2);
  const defaultFilename =
    filename ||
    `athenaeum_collections_${new Date().toISOString().slice(0, 10)}.json`;

  triggerFileDownload(jsonString, defaultFilename);
}

/**
 * Exports a single collection to a JSON file.
 */
export function exportSingleCollectionToJSON(collection: UserCollection): void {
  const safeName = collection.name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .slice(0, 32);

  const exportPayload: CollectionsExportFile = {
    $schema: 'https://athenaeum.library/schemas/collections-v1.json',
    version: 1,
    appName: 'Athenaeum Course Library',
    exportedAt: new Date().toISOString(),
    collectionCount: 1,
    totalCoursesReferenced: collection.courseIds.length,
    collections: [collection],
  };

  const jsonString = JSON.stringify(exportPayload, null, 2);
  triggerFileDownload(
    jsonString,
    `collection_${safeName}_${new Date().toISOString().slice(0, 10)}.json`
  );
}

/**
 * Validates and normalizes raw JSON data from an uploaded file or pasted string.
 * Supports:
 * 1. Standard export envelope: { version: 1, collections: [...] }
 * 2. Raw array of collections: [ { name, courseIds, ... }, ... ]
 * 3. Single collection object: { name, courseIds, ... }
 */
export function validateAndParseCollectionsJSON(rawJson: string): ValidationResult {
  if (!rawJson || !rawJson.trim()) {
    return {
      valid: false,
      collections: [],
      error: 'The uploaded file or input is empty.',
      totalCoursesCount: 0,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return {
      valid: false,
      collections: [],
      error: `Invalid JSON syntax: ${(err as Error).message}`,
      totalCoursesCount: 0,
    };
  }

  let rawList: unknown[] = [];

  if (Array.isArray(parsed)) {
    rawList = parsed;
  } else if (typeof parsed === 'object' && parsed !== null) {
    const record = parsed as Record<string, unknown>;
    if (Array.isArray(record.collections)) {
      rawList = record.collections;
    } else if (typeof record.name === 'string') {
      // Single collection format
      rawList = [record];
    } else {
      return {
        valid: false,
        collections: [],
        error:
          'Unrecognized format: Expected a "collections" array or an array of collection objects.',
        totalCoursesCount: 0,
      };
    }
  } else {
    return {
      valid: false,
      collections: [],
      error: 'JSON root must be an object or an array.',
      totalCoursesCount: 0,
    };
  }

  if (rawList.length === 0) {
    return {
      valid: false,
      collections: [],
      error: 'No collections found in the file.',
      totalCoursesCount: 0,
    };
  }

  const warnings: string[] = [];
  const validCollections: UserCollection[] = [];
  const uniqueCourseIds = new Set<string>();

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (typeof item !== 'object' || item === null) {
      warnings.push(`Item #${i + 1} was skipped because it is not an object.`);
      continue;
    }

    const rec = item as Record<string, unknown>;

    if (!rec.name || typeof rec.name !== 'string' || !rec.name.trim()) {
      warnings.push(`Item #${i + 1} was skipped because it does not have a valid name.`);
      continue;
    }

    // Sanitize courseIds
    let courseIds: string[] = [];
    if (Array.isArray(rec.courseIds)) {
      courseIds = rec.courseIds
        .filter((id) => typeof id === 'string' && id.trim())
        .map((id) => String(id).trim());
    }

    // De-duplicate courseIds
    const dedupedCourses = Array.from(new Set(courseIds));
    dedupedCourses.forEach((id) => uniqueCourseIds.add(id));

    const sanitizedCollection: UserCollection = {
      id:
        typeof rec.id === 'string' && rec.id.trim()
          ? rec.id.trim()
          : `col-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      name: rec.name.trim(),
      description: typeof rec.description === 'string' ? rec.description.trim() : '',
      courseIds: dedupedCourses,
      createdAt:
        typeof rec.createdAt === 'string' && !isNaN(Date.parse(rec.createdAt))
          ? rec.createdAt
          : new Date().toISOString(),
      color: typeof rec.color === 'string' ? rec.color : undefined,
    };

    validCollections.push(sanitizedCollection);
  }

  if (validCollections.length === 0) {
    return {
      valid: false,
      collections: [],
      error: 'None of the items in the file met the requirements for a collection.',
      warnings,
      totalCoursesCount: 0,
    };
  }

  return {
    valid: true,
    collections: validCollections,
    warnings: warnings.length > 0 ? warnings : undefined,
    totalCoursesCount: uniqueCourseIds.size,
  };
}

/**
 * Merges imported collections into existing user collections.
 * - 'merge': If a collection with the same name or ID already exists,
 *            combines their course IDs and keeps the most recent description.
 *            Otherwise appends the new collection.
 * - 'replace': Completely replaces existing collections with the imported set.
 */
export function mergeCollections(
  existing: UserCollection[],
  imported: UserCollection[],
  mode: 'merge' | 'replace'
): UserCollection[] {
  if (mode === 'replace') {
    return imported;
  }

  const result = [...existing];

  for (const imp of imported) {
    // Check match by ID or by name (case-insensitive)
    const existingIndex = result.findIndex(
      (ex) =>
        ex.id === imp.id ||
        ex.name.trim().toLowerCase() === imp.name.trim().toLowerCase()
    );

    if (existingIndex >= 0) {
      const match = result[existingIndex];
      // Combine courses
      const mergedCourses = Array.from(
        new Set([...match.courseIds, ...imp.courseIds])
      );
      result[existingIndex] = {
        ...match,
        name: imp.name || match.name,
        description: imp.description || match.description,
        courseIds: mergedCourses,
        color: imp.color || match.color,
      };
    } else {
      // Avoid ID clashes
      const hasIdClash = result.some((r) => r.id === imp.id);
      result.push({
        ...imp,
        id: hasIdClash
          ? `col-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`
          : imp.id,
      });
    }
  }

  return result;
}
