/**
 * Some embedding models expect the task to be written into the text itself.
 * `{text}` and `{title}` are replaced; the defaults follow Google's documented
 * retrieval prefixes for gemini-embedding-2.
 */
export interface EmbeddingTemplates {
  query: string;
  document: string;
}

const GEMINI_EMBEDDING_2_TEMPLATES: EmbeddingTemplates = {
  query: 'task: search result | query: {text}',
  document: 'title: {title} | text: {text}',
};

const PLAIN_TEMPLATES: EmbeddingTemplates = {
  query: '{text}',
  document: '{title}\n\n{text}',
};

export function embeddingTemplates(
  model: string,
  overrides: { query?: string; document?: string } = {},
): EmbeddingTemplates {
  const defaults = /(^|\/)gemini-embedding-2/.test(model)
    ? GEMINI_EMBEDDING_2_TEMPLATES
    : PLAIN_TEMPLATES;
  return {
    query: overrides.query ?? defaults.query,
    document: overrides.document ?? defaults.document,
  };
}

function fill(template: string, values: Record<string, string>): string {
  // One pass, so placeholders inside a title or note are left as written.
  return template.replace(
    /\{(title|text)\}/g,
    (_match, key: string) => values[key] ?? '',
  );
}

export function formatQuery(
  templates: EmbeddingTemplates,
  text: string,
): string {
  return fill(templates.query, { text, title: 'none' });
}

export function formatDocument(
  templates: EmbeddingTemplates,
  title: string,
  text: string,
): string {
  return fill(templates.document, { text, title });
}
