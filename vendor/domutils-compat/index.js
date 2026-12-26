// Cheerio's selector engine still uses the node guards re-exported by v3.
// Remove this bridge once cheerio-select and css-select accept domutils v4.
export * from 'domutils-next';
export { isTag, isText, isCDATA, isComment, isDocument, hasChildren } from 'domhandler';
