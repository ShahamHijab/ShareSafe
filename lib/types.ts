export type Category =
  | "Email"
  | "Pakistan phone"
  | "Pakistan address"
  | "Bank account"
  | "Person name"
  | "CNIC"
  | "IP address"
  | "URL"
  | "Possible secret"
  | "Stripe key"
  | "Google key"
  | "Slack token"
  | "JWT"
  | "Private key"
  | "High-entropy string"
  | "Card number"
  | "Date of birth"
  | "Passport number"
  | "Driving licence"
  | "National ID"
  | "Licence plate"
  | "Signature"
  | "Custom rule"
  | "QR code"
  | "Barcode"
  | "Face";

export type Rect = { x: number; y: number; width: number; height: number };

export type Detection = {
  id: string;
  category: Category;
  text: string;
  confidence: "Pattern match" | "Heuristic" | "Model detection";
  rect: Rect;
  selected: boolean;
  /** Name of the user-defined rule that produced this detection (category "Custom rule"). */
  ruleName?: string;
};

/** Title shown for a detection in review lists. */
export function detectionTitle(d: Pick<Detection, "category" | "ruleName">): string {
  return d.category === "Custom rule" && d.ruleName ? `Custom rule · ${d.ruleName}` : d.category;
}
