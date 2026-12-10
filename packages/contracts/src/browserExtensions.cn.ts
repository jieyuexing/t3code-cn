import * as Schema from "effect/Schema";

export interface DesktopPreviewExtensionsCn {
  /** False on incognito/in-memory partitions where Electron refuses extensions. */
  readonly supported: boolean;
  readonly violentmonkeyId: string | null;
  readonly dashboardUrl: string | null;
  readonly bridgeBaseUrl: string | null;
  readonly kissScriptUrl: string | null;
  readonly xTranslatorScriptUrl?: string | null;
}

export const DesktopPreviewExtensionsCnSchema: Schema.Codec<DesktopPreviewExtensionsCn> =
  Schema.Struct({
    supported: Schema.Boolean,
    violentmonkeyId: Schema.NullOr(Schema.String),
    dashboardUrl: Schema.NullOr(Schema.String),
    bridgeBaseUrl: Schema.NullOr(Schema.String),
    kissScriptUrl: Schema.NullOr(Schema.String),
    xTranslatorScriptUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
  });
