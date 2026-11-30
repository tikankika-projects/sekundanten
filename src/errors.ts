export class DeliveryError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "DeliveryError";
  }
}

export function fail(code: string, message: string): never {
  throw new DeliveryError(code, message);
}

export function failTexts(code: string, texts: { sv: string; en: string }): never {
  fail(code, `${texts.sv}\n${texts.en}`);
}
