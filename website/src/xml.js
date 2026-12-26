// Map the browser XML tree to the small subset of htmlparser2 used by the mobile importer.
export const DomUtils = {
  isTag: (node) => !!node.name,
  textContent: (node) => node.element.textContent,
};
export function parseDocument(xml) {
  if (/<!ENTITY/i.test(xml)) throw Error("TabXmlInvalid");
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.querySelector("parsererror")) throw Error("TabXmlInvalid");
  let budget = 250000;
  function convert(element, depth) {
    if (depth > 96 || --budget < 0) throw Error("TabXmlTooLarge");
    return {
      name: element.localName,
      element,
      attribs: Object.fromEntries(
        Array.from(element.attributes, (a) => [a.name, a.value]),
      ),
      children: Array.from(element.children, (n) => convert(n, depth + 1)),
    };
  }
  return { children: [convert(doc.documentElement, 0)] };
}
