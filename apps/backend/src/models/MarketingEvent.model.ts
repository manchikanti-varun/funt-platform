import mongoose, { Schema } from "mongoose";

export const MARKETING_EVENT_TYPES = [
  "page_view",
  "session_start",
  "session_end",
  "scroll_depth",
  "cta_click",
  "course_explore_click",
  "course_interest",
  "contact_form_start",
  "contact_form_submit",
  "contact_form_success",
  "contact_form_failure",
  "whatsapp_click",
  "email_click",
  "phone_click",
  "registration_redirect",
] as const;
export type MarketingEventType = (typeof MARKETING_EVENT_TYPES)[number];

/** Raw event. The unique eventId makes ingestion idempotent (retries and double sends collapse). */
const schema = new Schema(
  {
    eventId: { type: String, required: true, unique: true },
    sessionId: { type: String, required: true },
    visitorId: { type: String, required: true },
    type: { type: String, required: true, enum: MARKETING_EVENT_TYPES },
    ts: { type: Date, required: true },
    path: { type: String, maxlength: 200 },
    /** Small, validated, non-personal properties (cta id, course id, scroll depth, form kind). */
    props: { type: Schema.Types.Mixed },
  },
  { timestamps: false }
);
schema.index({ type: 1, ts: 1 });
schema.index({ sessionId: 1, ts: 1 });
schema.index({ visitorId: 1, type: 1, ts: 1 });
schema.index({ ts: 1 }, { expireAfterSeconds: 180 * 86400, name: "ttl_ts" });

export const MarketingEventModel = mongoose.model("MarketingEvent", schema);
