import { formatMoney } from "./format";

const ALLOWED = new Set(["B", "STRONG", "I", "EM", "U", "UL", "OL", "LI", "P", "BR", "DIV"]);

/** Sanitizes note HTML down to a small formatting whitelist. */
export function sanitizeHtml(input: string): string {
  if (!input) return "";
  if (typeof window === "undefined") return input.replace(/<[^>]+>/g, "");
  const doc = new DOMParser().parseFromString(`<div>${input}</div>`, "text/html");
  const root = doc.body.firstElementChild;
  if (!root) return "";
  const walk = (node: Node) => {
    const children = [...node.childNodes];
    for (const child of children) {
      if (child.nodeType === Node.TEXT_NODE) continue;
      if (child.nodeType !== Node.ELEMENT_NODE) {
        child.remove();
        continue;
      }
      const element = child as HTMLElement;
      if (!ALLOWED.has(element.tagName)) {
        const text = doc.createTextNode(element.textContent ?? "");
        element.replaceWith(text);
        continue;
      }
      for (const attribute of [...element.attributes]) element.removeAttribute(attribute.name);
      walk(element);
    }
  };
  walk(root);
  return root.innerHTML;
}

export function isRichText(value: string | null | undefined): boolean {
  return Boolean(value && /<(b|strong|i|em|u|ul|ol|li|p|br|div)[\s>]/i.test(value));
}

export function plainText(value: string | null | undefined): string {
  if (!value) return "";
  if (typeof window === "undefined") return value.replace(/<[^>]+>/g, " ");
  const doc = new DOMParser().parseFromString(value, "text/html");
  return doc.body.textContent ?? "";
}

export const TOKENS = [
  { token: "{{contact.first_name}}", label: "First name" },
  { token: "{{contact.last_name}}", label: "Last name" },
  { token: "{{contact.city}}", label: "City" },
  { token: "{{company.name}}", label: "Company" },
  { token: "{{deal.amount}}", label: "Deal amount" },
  { token: "{{deal.close_date}}", label: "Deal close date" },
];

export function applyTokens(
  text: string,
  values: { firstName?: string; lastName?: string; city?: string; company?: string; amount?: number; closeDate?: string },
): string {
  return text
    .replaceAll("{{contact.first_name}}", values.firstName || "{{contact.first_name}}")
    .replaceAll("{{contact.last_name}}", values.lastName || "{{contact.last_name}}")
    .replaceAll("{{contact.city}}", values.city || "{{contact.city}}")
    .replaceAll("{{company.name}}", values.company || "{{company.name}}")
    .replaceAll("{{deal.amount}}", values.amount ? formatMoney(values.amount) : "{{deal.amount}}")
    .replaceAll("{{deal.close_date}}", values.closeDate || "{{deal.close_date}}");
}

export function missingTokens(text: string): string[] {
  return [...text.matchAll(/\{\{[^}]+\}\}/g)].map((match) => match[0]);
}
