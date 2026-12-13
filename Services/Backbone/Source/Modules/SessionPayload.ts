import { XMLParser, XMLValidator } from "fast-xml-parser";

const parser = new XMLParser({
  ignoreAttributes:false, attributeNamePrefix:"", parseTagValue:false,
  parseAttributeValue:false, processEntities:false,
});
const maxBytes = 65_536;

/** The source client writes an XML element. Existing endpoints also accept the attribute form. */
export function readSessionPayload(value: unknown) {
  if (typeof value!=="string" || value.length>maxBytes) return null;
  try {
    const decoded = Buffer.from(value,"base64").toString("utf8");
    const xml = decoded.trimStart().startsWith("<") ? decoded : decodeURIComponent(value);
    if (Buffer.byteLength(xml)>maxBytes || /<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml)!==true) return null;
    const data = parser.parse(xml)?.data?.["game-session"];
    const matchId = data?.["tournament-match-id"];
    if (typeof matchId!=="string" || !/^\d{1,32}$/.test(matchId)) return null;
    return {matchId,data};
  } catch {
    return null;
  }
}
