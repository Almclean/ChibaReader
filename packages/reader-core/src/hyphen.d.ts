// The hyphen package ships CommonJS without type declarations.
declare module "hyphen/*/index.js" {
  export function hyphenateSync(text: string, options?: { hyphenChar?: string; minWordLength?: number }): string;
}
