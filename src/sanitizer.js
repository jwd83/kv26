const URL_RE = /\b(?:https?:\/\/|www\.)\S+|\bdiscord(?:app)?\.com\/\S+|\bdiscord\.gg\/\S+/gi;
const MARKDOWN_LINK_RE = /\[([^\]]+)\]\((?:https?:\/\/|www\.)[^)]+\)/gi;
const CUSTOM_EMOJI_RE = /<a?:[A-Za-z0-9_~]+:\d+>/g;
const DISCORD_TAG_RE = /<(?:@!?|@&|#|t:)[^>]*\d{5,}[^>]*>/g;
const LONG_NUMBER_RE = /\b\d{7,}\b/g;
const MARKDOWN_CONTROL_RE = /[*_`~|>]+/g;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/g;
const WHITESPACE_RE = /\s+/g;

export function sanitizeMessageText(text, maxChars) {
  let clean = text.trim();
  if (!clean) {
    return "";
  }

  clean = clean.replace(MARKDOWN_LINK_RE, "$1");
  clean = clean.replace(URL_RE, " ");
  clean = clean.replace(CUSTOM_EMOJI_RE, " ");
  clean = clean.replace(DISCORD_TAG_RE, " ");
  clean = clean.replaceAll("@everyone", " ").replaceAll("@here", " ");
  clean = clean.replace(LONG_NUMBER_RE, " ");
  clean = clean.replace(MARKDOWN_CONTROL_RE, "");
  clean = clean.replace(CONTROL_CHAR_RE, " ");
  clean = clean.replace(WHITESPACE_RE, " ").trim();

  if (!clean) {
    return "";
  }
  if (clean.length <= maxChars) {
    return clean;
  }

  let trimmed = clean.slice(0, maxChars);
  const lastSpace = trimmed.lastIndexOf(" ");
  if (lastSpace > 0) {
    trimmed = trimmed.slice(0, lastSpace);
  }
  trimmed = trimmed.trim();
  return `${trimmed || clean.slice(0, maxChars).trim()}...`;
}

export function sanitizeSpeakerHandle(handle) {
  const clean = sanitizeMessageText(handle, 40).replace(/^[@# ]+|[@# ]+$/g, "");
  return clean || "Someone";
}
