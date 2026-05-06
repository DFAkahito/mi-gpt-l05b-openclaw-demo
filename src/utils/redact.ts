const kSensitiveKeyPattern =
  /(password|pass$|secret|token|cookie|authorization|api[_-]?key|user[_-]?id|accountcacheinline)/i;

const maskString = (value: string) => {
  if (!value) {
    return value;
  }
  if (value.length <= 6) {
    return "***";
  }
  return `${value.slice(0, 3)}***${value.slice(-2)}`;
};

const redactEntry = (key: string, value: unknown): unknown => {
  if (value == null) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactEntry(key, item));
  }
  if (typeof value === "object") {
    return redactSensitive(value as Record<string, unknown>);
  }
  if (typeof value === "string" && kSensitiveKeyPattern.test(key)) {
    return maskString(value);
  }
  return value;
};

export const redactSensitive = <T = unknown>(value: T): T => {
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitive(item)) as T;
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, item]) => [
      key,
      redactEntry(key, item),
    ])
  ) as T;
};
