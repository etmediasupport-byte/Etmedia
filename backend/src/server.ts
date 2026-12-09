import express from "express";
import compression from "compression";
import http from "http";
import { Server } from "socket.io";
import cors from "cors";
import dotenv from "dotenv";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import nodemailer from "nodemailer";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import crypto from "crypto";
import Razorpay from "razorpay";
import QRCode from "qrcode";
import { initDatabase, pool, ensureEventsTable, ensureMediaUploadsTable, ensureGalleryTable, ensureNewAdminTables, ensureEventPaymentsTable, ensureSectorsTable, DEFAULT_EMAIL_SUBJECT_CONFIGS, ensureTermsAndConditionsTable, seedDefaultTermsAndConditions, DEFAULT_TERMS_CLAUSES, ensurePromotionTemplatesTable, DEFAULT_PROMOTION_TEMPLATES } from "./db.js";
import { Resvg } from "@resvg/resvg-js";

dotenv.config();

// SECURITY: All secrets are read ONLY from environment variables (.env / hosting panel).
// Never hardcode credentials in source code — this repository is public.
function warnMissingEnv(name: string, impact: string) {
  console.error(`[Config] ⚠️ Missing required environment variable ${name}. ${impact}`);
}

function unescapeHtmlText(value: any): any {
  if (typeof value !== "string") return value;
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

// Razorpay SDK Credentials & Instance Initialization
// Hosting panels sometimes keep the quotes typed around a value ("rzp_live_..."): drop them and spaces
const cleanEnvValue = (v: any) => String(v || "").trim().replace(/^(['"])(.*)\1$/, "$2").trim();
const razorpayKeyId = cleanEnvValue(process.env.RAZORPAY_KEY_ID);
const razorpayKeySecret = cleanEnvValue(process.env.RAZORPAY_KEY_SECRET);
if (!razorpayKeyId || !razorpayKeySecret) {
  warnMissingEnv("RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET", "Online payments are disabled until it is set.");
} else if (!/^rzp_(live|test)_/.test(razorpayKeyId)) {
  console.warn("[Razorpay] RAZORPAY_KEY_ID does not look like a Razorpay key id (expected rzp_live_... or rzp_test_...).");
}

/** Readable details of a Razorpay API error (the SDK rejects with { statusCode, error: { code, description } }). */
function razorpayErrorInfo(err: any): { status: number; code: string; description: string; isAuth: boolean } {
  const status = Number(err?.statusCode) || 0;
  const code = String(err?.error?.code || err?.code || "");
  const description = String(err?.error?.description || err?.message || "Unknown payment gateway error");
  const isAuth = status === 401 || /authentication failed|invalid api key|key_id/i.test(description);
  return { status, code, description, isAuth };
}

const razorpayClient: any = razorpayKeyId && razorpayKeySecret
  ? new Razorpay({ key_id: razorpayKeyId, key_secret: razorpayKeySecret })
  : null;

// Hostinger SMTP Mailer Credentials & Nodemailer Setup
const smtpHost = process.env.SMTP_HOST || "smtp.hostinger.com";
const smtpPort = Number(process.env.SMTP_PORT) || 465;
const smtpUser = (process.env.SMTP_USER || "registration@executivetalksmedia.in").trim();
const smtpPass = (process.env.SMTP_PASS || "").trim();
if (!smtpPass) {
  warnMissingEnv("SMTP_PASS", "Outgoing emails will fail until it is set.");
}
const smtpFrom = process.env.SMTP_FROM || `"Executive Talks Media Business Intelligence" <${smtpUser}>`;
const replyToEmail = (process.env.REPLY_TO || "registration@executivetalksmedia.in").trim();
const adminEmail = (process.env.ADMIN_EMAIL || "registration@executivetalksmedia.in, srikanth@executivetalksmedia.in").trim();
const supportEmail = process.env.SUPPORT_EMAIL || "registration@executivetalksmedia.in";

const mailTransporter = nodemailer.createTransport({
  pool: true,
  maxConnections: 5,
  maxMessages: 100,
  rateDelta: 1000,
  rateLimit: 5,
  host: smtpHost,
  port: smtpPort,
  secure: smtpPort === 465 ? true : process.env.SMTP_SECURE !== "false",
  auth: {
    user: smtpUser,
    pass: smtpPass,
  },
  tls: {
    rejectUnauthorized: false, // Prevents SSL certificate validation issues on web hosts
  },
});

mailTransporter.verify((err, success) => {
  if (err) {
    console.error("[Nodemailer] ⚠️ Mailer verification error:", err.message);
  } else {
    console.log(`[Nodemailer] ✅ SMTP transporter ready (${smtpHost}:${smtpPort} as ${smtpUser})`);
  }
});

// --- CENTRALIZED BACKEND VALIDATION HELPERS ---
const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

const BACKEND_SPAM_TOKENS = new Set([
  "test", "testing", "tester", "asdf", "asdfgh", "asdfghjk", "qwerty", "qwertyuiop", "zxcv", "zxcvbnm",
  "none", "na", "n/a", "null", "undefined", "dummy", "xyz", "abc", "sample", "random", "fake", "temp",
  "aaaa", "bbbb", "cccc", "dddd", "xxxx", "yyyy", "zzzz", "1234", "12345", "123456",
  "dedddddd", "dfffsf", "dsdfsfs", "fdgsfgsefe"
]);

const BACKEND_KEYBOARD_WALKS = [
  "asdf", "sdfg", "dfgh", "fghj", "ghjk", "hjkl",
  "fdsa", "gfds", "hgfd", "jhgf", "kjhg", "lkjh",
  "qwer", "wert", "erty", "rtyu", "tyui", "yuio", "uiop",
  "rewq", "trew", "ytre", "uytr", "iuyt", "oiuy", "poiu",
  "zxcv", "xcvb", "cvbn", "vbnm",
  "vcxz", "bvxc", "nbvc", "mbvn",
];

function isSpamText(val: any): boolean {
  if (!val || typeof val !== "string") return false;
  const clean = val.trim().toLowerCase();
  if (clean.length === 0) return false;

  if (BACKEND_SPAM_TOKENS.has(clean)) return true;

  for (const walk of BACKEND_KEYBOARD_WALKS) {
    if (clean.includes(walk)) return true;
  }

  if (/(.)\1{2,}/i.test(clean)) return true;
  if (/(.{2})\1{2,}/i.test(clean)) return true;
  if (/(.{3})\1{2,}/i.test(clean)) return true;

  const words = clean.split(/[\s,./&()-]+/).filter(Boolean);
  for (const w of words) {
    if (w.length >= 4 && !/[aeiouy]/.test(w)) {
      const isKnownAcronym = /^(vp|hr|md|gm|cfo|cto|chro|ceo|coo|cmo|cso|cio|cpo|pm|qa|tcs|ibm|hcl|mrf|bhel|ntpc|ongc|sbi|hdfc|icici|dlf|itc)$/i.test(w);
      if (!isKnownAcronym) return true;
    }

    const consonantClusters = w.match(/[^aeiouy\d\s]{4,}/gi);
    if (consonantClusters) {
      const allowedClusters = ["ngth", "tchs", "rths", "sch", "phth", "str", "ndst"];
      const hasDisallowed = consonantClusters.some((c) => !allowedClusters.includes(c.toLowerCase()));
      if (hasDisallowed) return true;
    }

    if (w.length >= 5) {
      const uniqueChars = new Set(w.split("")).size;
      if (uniqueChars <= 3) return true;
    }

    if (w.length >= 6 && /^[asdfghjkl]+$/.test(w)) {
      const homeRowUnique = new Set(w.split("")).size;
      if (homeRowUnique <= 4 || !/[aeiouy]/.test(w) || /(.)\1/i.test(w)) {
        return true;
      }
    }
  }
  return false;
}

function isValidEmail(email: any): boolean {
  if (!email || typeof email !== "string") return false;
  const trimmed = email.trim();
  if (!EMAIL_REGEX.test(trimmed)) return false;
  const domain = trimmed.split("@")[1];
  if (!domain || !domain.includes(".") || domain.endsWith(".")) return false;
  return !isSpamText(trimmed.split("@")[0]);
}

function isValidPhone(phone: any): boolean {
  if (!phone || typeof phone !== "string") return false;
  const digits = phone.replace(/\D/g, "");
  let subscriber = digits;
  if (digits.length === 12 && digits.startsWith("91")) {
    subscriber = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith("0")) {
    subscriber = digits.slice(1);
  }
  if (subscriber.length !== 10) return false;
  if (!/^[6-9]/.test(subscriber)) return false;
  if (/^(\d)\1{9}$/.test(subscriber)) return false;
  if (/^(\d{2})\1{4}$/.test(subscriber)) return false;
  if (/^(\d{3})\1{2}\d$/.test(subscriber) || /^(\d{5})\1$/.test(subscriber)) return false;

  const sequentialPatterns = [
    "0123456789", "1234567890", "2345678901", "3456789012",
    "9876543210", "8765432109", "7654321098", "6543210987",
    "1122334455", "5544332211", "9988776655"
  ];
  if (sequentialPatterns.includes(subscriber)) return false;

  const uniqueDigits = new Set(subscriber.split("")).size;
  if (uniqueDigits <= 2) return false;

  return true;
}

function isValidName(name: any): boolean {
  if (!name || typeof name !== "string") return false;
  const trimmed = name.trim();
  if (trimmed.length < 2 || trimmed.length > 80) return false;
  if (!/^[a-zA-Z\s.'-]+$/.test(trimmed)) return false;
  return !isSpamText(trimmed);
}

function isValidDesignation(desig: any): boolean {
  if (!desig || typeof desig !== "string") return false;
  const trimmed = desig.trim();
  if (trimmed.length < 2 || trimmed.length > 80) return false;
  if (!/[a-zA-Z]/.test(trimmed)) return false;
  if (!/^[a-zA-Z0-9\s.,/&()-]+$/.test(trimmed)) return false;
  return !isSpamText(trimmed);
}

function isValidLocation(loc: any): boolean {
  if (!loc || typeof loc !== "string") return false;
  const trimmed = loc.trim();
  if (trimmed.length < 2 || trimmed.length > 120) return false;
  if (!/[a-zA-Z]/.test(trimmed)) return false;
  return !isSpamText(trimmed);
}

function isValidCompanyName(comp: any): boolean {
  if (!comp || typeof comp !== "string") return false;
  const trimmed = comp.trim();
  if (trimmed.length < 2 || trimmed.length > 100) return false;
  if (!/[a-zA-Z0-9]/.test(trimmed)) return false;
  return !isSpamText(trimmed);
}

interface RegistrationEmailPayload {
  registrationId?: string;
  firstName: string;
  lastName?: string;
  fullName?: string;
  email: string;
  phone?: string;
  organization?: string;
  designation?: string;
  city?: string;
  country?: string;
  registrationCategory?: string;
  registeringCity?: string;
  referralSource?: string;
  eventId?: string;
  eventTitle?: string;
  paymentStatus?: string;
  paymentId?: string;
  razorpayOrderId?: string;
  paymentAmount?: number;
  passPrice?: number;
  gstAmount?: number;
  discountAmount?: number;
  awardNomination?: string;
  awardCategory?: string;
  awardTeamCategory?: string;
  awardNominationFee?: number;
  teamAwardNomination?: string;
  teamAwardCategory?: string;
  teamAwardFee?: number;
  orgAwardNomination?: string;
  orgAwardCategory?: string;
  orgAwardFee?: number;
  couponApplied?: string;
  createdAt?: string;
}

export async function getDynamicEmailContent(
  configId: string,
  variables: Record<string, any>,
  fallbacks?: { subject?: string; intro?: string; body?: string; notes?: string }
): Promise<{
  subject: string;
  intro: string;
  body: string;
  notes: string;
  bodyHtml: string;
}> {
  try {
    let config: any = null;
    if (pool) {
      const [rows]: any = await pool.query(
        "SELECT * FROM email_subject_configs WHERE id = ? AND is_active = 1 LIMIT 1",
        [configId]
      );
      if (rows && rows.length > 0) {
        config = rows[0];
      }
    }

    if (!config) {
      config = DEFAULT_EMAIL_SUBJECT_CONFIGS.find((c) => c.id === configId);
    }

    const eventName = (variables.event_name || variables.eventTitle || variables.eventName || "Executive Talks Conclave").trim();
    const delegateName = (variables.delegate_name || variables.candidateName || variables.fullName || variables.name || "Executive Delegate").trim();
    const passId = (variables.pass_id || variables.regId || variables.registrationId || variables.certId || "").trim();
    const company = (variables.company || variables.organization || variables.company_name || "").trim();
    const category = (variables.category || variables.registrationCategory || variables.regCategory || "Delegate").trim();
    const city = (variables.city || "Hyderabad").trim();
    const date = (variables.date || variables.eventDate || "Upcoming Summit").trim();
    const time = (variables.time || variables.eventTime || "09:00 AM — 06:00 PM IST").trim();
    const venue = (variables.venue || variables.venue_address || variables.eventVenue || "Convention Centre").trim();

    const replaceTokens = (text: string) => {
      if (!text) return "";
      return text
        .replace(/{event_name}/gi, eventName)
        .replace(/{{event_name}}/gi, eventName)
        .replace(/{delegate_name}/gi, delegateName)
        .replace(/{{delegate_name}}/gi, delegateName)
        .replace(/{name}/gi, delegateName)
        .replace(/{{name}}/gi, delegateName)
        .replace(/{pass_id}/gi, passId)
        .replace(/{{pass_id}}/gi, passId)
        .replace(/{company}/gi, company)
        .replace(/{{company}}/gi, company)
        .replace(/{category}/gi, category)
        .replace(/{{category}}/gi, category)
        .replace(/{city}/gi, city)
        .replace(/{{city}}/gi, city)
        .replace(/{date}/gi, date)
        .replace(/{{date}}/gi, date)
        .replace(/{time}/gi, time)
        .replace(/{{time}}/gi, time)
        .replace(/{venue}/gi, venue)
        .replace(/{{venue}}/gi, venue);
    };

    // 1. Subject
    let subjectTemplate = config?.subject_template || fallbacks?.subject || "";
    if (!subjectTemplate.trim() && config?.prefix) {
      subjectTemplate = `${config.prefix}{event_name}${config.suffix || ""}`;
    }
    let subject = replaceTokens(subjectTemplate);
    if (config?.prefix && !subjectTemplate.includes(config.prefix)) {
      subject = `${config.prefix}${subject}`;
    }
    if (config?.suffix && !subjectTemplate.includes(config.suffix)) {
      subject = `${subject}${config.suffix}`;
    }
    subject = subject
      .replace(/\(\s*\)/g, "")
      .replace(/\s+—\s*$/g, "")
      .replace(/\s+-\s*$/g, "")
      .replace(/\s{2,}/g, " ")
      .trim();

    // 2. Intro
    const introTemplate = config?.body_intro || fallbacks?.intro || `Dear ${delegateName},`;
    const intro = replaceTokens(introTemplate);

    // 3. Body
    const bodyTemplate = config?.body_template || fallbacks?.body || "";
    const body = replaceTokens(bodyTemplate);

    // 4. Notes
    const notesTemplate = config?.body_notes || fallbacks?.notes || "";
    const notes = replaceTokens(notesTemplate);

    // 5. Convert body to HTML paragraphs if plain text
    let bodyHtml = body;
    if (bodyHtml && !bodyHtml.includes("<p>") && !bodyHtml.includes("<div>")) {
      bodyHtml = bodyHtml
        .split("\n\n")
        .map((p) => `<p style="margin: 0 0 14px 0; font-size: 14px; line-height: 1.6; color: #334155;">${p.replace(/\n/g, "<br/>")}</p>`)
        .join("");
    }

    return {
      subject: subject || fallbacks?.subject || "Executive Talks Media Business Intelligence",
      intro,
      body,
      notes,
      bodyHtml,
    };
  } catch (err) {
    console.warn(`[EmailContent] Error generating dynamic email content for ${configId}:`, err);
    return {
      subject: fallbacks?.subject || "Executive Talks Media Business Intelligence",
      intro: `Dear ${variables.delegate_name || "Delegate"},`,
      body: fallbacks?.body || "",
      notes: fallbacks?.notes || "",
      bodyHtml: fallbacks?.body || "",
    };
  }
}

export async function getDynamicEmailSubject(
  configId: string,
  variables: Record<string, any>,
  fallbackSubject?: string
): Promise<string> {
  const content = await getDynamicEmailContent(configId, variables, { subject: fallbackSubject });
  // Subjects are plain text: undo HTML escaping applied to user-supplied values
  return unescapeHtmlText(content.subject);
}

export async function getEventTerms(eventIdOrSlug?: string): Promise<{
  id: string;
  title: string;
  description: string;
  clauses: Array<{ num: string; title: string; content: string; isWarning?: boolean }>;
}> {
  try {
    let termsId: string | null = null;
    if (eventIdOrSlug && pool) {
      const [evRows]: any = await pool.query(
        "SELECT terms_id FROM events WHERE id = ? OR slug = ? LIMIT 1",
        [eventIdOrSlug, eventIdOrSlug]
      );
      if (evRows && evRows.length > 0 && evRows[0].terms_id) {
        termsId = evRows[0].terms_id;
      }
    }

    if (termsId && pool) {
      const [tRows]: any = await pool.query(
        "SELECT * FROM terms_and_conditions WHERE id = ? LIMIT 1",
        [termsId]
      );
      if (tRows && tRows.length > 0) {
        const row = tRows[0];
        let clauses = [];
        try {
          clauses = typeof row.clauses === "string" ? JSON.parse(row.clauses) : row.clauses;
        } catch (e) {
          clauses = DEFAULT_TERMS_CLAUSES;
        }
        return {
          id: row.id,
          title: row.title || "EVENT REGISTRATION – TERMS & CONDITIONS",
          description: row.description || "",
          clauses: Array.isArray(clauses) && clauses.length > 0 ? clauses : DEFAULT_TERMS_CLAUSES,
        };
      }
    }

    // Default template from DB
    if (pool) {
      const [defRows]: any = await pool.query(
        "SELECT * FROM terms_and_conditions WHERE is_default = 1 LIMIT 1"
      );
      if (defRows && defRows.length > 0) {
        const row = defRows[0];
        let clauses = [];
        try {
          clauses = typeof row.clauses === "string" ? JSON.parse(row.clauses) : row.clauses;
        } catch (e) {
          clauses = DEFAULT_TERMS_CLAUSES;
        }
        return {
          id: row.id,
          title: row.title || "EVENT REGISTRATION – TERMS & CONDITIONS",
          description: row.description || "",
          clauses: Array.isArray(clauses) && clauses.length > 0 ? clauses : DEFAULT_TERMS_CLAUSES,
        };
      }
    }
  } catch (err) {
    console.warn("[Terms] Error fetching event terms:", err);
  }

  return {
    id: "terms-default-10",
    title: "EVENT REGISTRATION – TERMS & CONDITIONS",
    description: "Standard 10-clause terms & conditions for executive conclaves and summits.",
    clauses: DEFAULT_TERMS_CLAUSES,
  };
}

async function sendRegistrationConfirmationEmail(data: RegistrationEmailPayload) {
  data = escapeHtmlFields(data as any) as any; // user-supplied text is placed into HTML
  const regId = data.registrationId || `REG-${Date.now()}`;
  const effectiveFirstName = data.firstName || "Delegate";
  const effectiveFullName = data.fullName || `${effectiveFirstName} ${data.lastName || ""}`.trim();
  const eventName = data.eventTitle || "Executive Talks Media Leadership Summit 2026";
  const userEmail = data.email.trim();
  const regCategory = data.registrationCategory || "Executive Delegate";
  const regPhone = data.phone || "N/A";
  const regOrg = data.organization || "N/A";
  const regDesig = data.designation || "Delegate";
  const regCity = data.city || "N/A";
  const regCountry = data.country || "India";
  const regTargetCity = data.registeringCity || regCity;
  const regReferral = data.referralSource || "Direct";
  const payStatus = data.paymentStatus || (data.paymentId ? "Paid" : (data.paymentAmount && data.paymentAmount > 0 ? "Pending" : "Free"));
  const payId = data.paymentId || "N/A";
  const razorpayOrderId = data.razorpayOrderId || "N/A";
  const payAmount = data.paymentAmount !== undefined ? Number(data.paymentAmount) : 0;
  const coupon = data.couponApplied || "None";
  const regDate = data.createdAt || new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });

  const invoiceNo = `ETM-INV-${regId.replace(/[^a-zA-Z0-9]/g, "").slice(-8).toUpperCase()}`;
  const taxableBase = payAmount > 0 ? Math.round(payAmount / 1.18) : 0;
  const gstTotal = payAmount > 0 ? (payAmount - taxableBase) : 0;
  const cgst = Math.round(gstTotal / 2);
  const sgst = gstTotal - cgst;

  const baseUrl = (process.env.PUBLIC_URL || process.env.SITE_URL || "https://www.executivetalksmedia.in").replace(/\/$/, "");
  const adminScannerUrl = `${baseUrl}/admin/scanner`;
  const adminLoginUrl = `${baseUrl}/admin/login`;
  // Delegate-facing links: the poster studio (loads this delegate's poster by pass id) and the public event page.
  // (The /verify-pass page is for gate staff only and shows "Access Restricted" to delegates.)
  const eventRef = encodeURIComponent(String(data.eventId || "").trim() || "hr-recall-2k26");
  const posterUrl = `${baseUrl}/events/${eventRef}/social-poster?regId=${encodeURIComponent(regId)}`;
  const eventPageUrl = `${baseUrl}/events/${eventRef}`;
  const promoStyle = await getActivePromotionStyle(data.eventId);

  // Encode pure Secure Gate Token into the QR code
  const qrTokenPayload = `ETM-GATE:${regId}`;
  const delegateSubjectConfigId = payStatus === "Approved (Free Pass)" ? "free_pass_granted" : "delegate_pass";

  // ⚡ INSTANT PRE-FETCH: Fetch QR Buffer, Dynamic Subjects, and Event Terms concurrently in parallel
  const [qrCodeBuffer, dynamicUserSubject, dynamicAdminSubject, termsData] = await Promise.all([
    QRCode.toBuffer(qrTokenPayload, {
      errorCorrectionLevel: "M",
      type: "png",
      width: 280,
      margin: 1,
      color: {
        dark: "#0891B2",
        light: "#FFFFFF",
      },
    }).catch((qrErr) => {
      console.error("[Nodemailer] Error generating QR Code PNG Buffer:", qrErr);
      return null;
    }),
    getDynamicEmailSubject(delegateSubjectConfigId, {
      event_name: eventName,
      delegate_name: effectiveFullName,
      pass_id: regId,
      category: regCategory,
      company: regOrg,
      city: regCity,
    }, `🎉 Official Delegate Pass: ${eventName} (${regId})`),
    getDynamicEmailSubject("admin_new_registration", {
      event_name: eventName,
      delegate_name: effectiveFullName,
      pass_id: regId,
      category: regCategory,
      company: regOrg,
    }, `🚨 [New Delegate Registration] ${effectiveFullName} (${regCategory}) — ${eventName}`),
    getEventTerms(data.eventId || data.eventTitle),
  ]);
  const termsPlainList = termsData.clauses
    .map((c) => `${c.num}. ${c.title}: ${c.content}`)
    .join("\n");
  const termsHtmlList = termsData.clauses
    .map(
      (c) => `<li style="${
        c.isWarning
          ? "margin-bottom: 8px; background-color: #fef2f2; border: 1px solid #fecaca; border-left: 4px solid #ef4444; border-radius: 8px; padding: 8px 10px; list-style-position: inside;"
          : "margin-bottom: 8px;"
      }">
        <strong>${c.title}:</strong> ${c.content}
      </li>`
    )
    .join("\n");

  // 1. EMAIL TO DELEGATE (PERSONALIZED INBOX DELIVERY)
  const userMailOptions: any = {
    from: `"Executive Talks Media Business Intelligence" <${smtpUser}>`,
    replyTo: replyToEmail || supportEmail || smtpUser,
    to: userEmail,
    subject: dynamicUserSubject,
    text: `
Dear ${effectiveFullName},

Thank you for registering for ${eventName} with Executive Talks Media Business Intelligence. Your entry pass and scannable QR ticket have been confirmed.

DELEGATE PASS DETAILS:
- Full Name: ${effectiveFullName}
- Email: ${userEmail}
- Pass Category: ${regCategory}
- Event / Summit: ${eventName}
- Pass ID: ${regId}
- Official Pass Verification Link: ${baseUrl}/verify-pass/${encodeURIComponent(regId)}
- Your "I'm Attending" Poster (view & download): ${posterUrl}

VENUE CHECK-IN INSTRUCTION:
Present the attached official QR code ticket upon arrival at the venue reception desk. Event coordinators will scan your pass using the authorized gate scanner to issue your admission badge.
Pass Token ID: ${regId}

${termsData.title.toUpperCase()}:
${termsPlainList}

Regards,
ET Media Business Intelligence
registration@executivetalksmedia.in
www.executivetalksmedia.in
`,
    html: `
      <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 620px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 20px; background-color: #ffffff; overflow: hidden; box-shadow: 0 10px 30px rgba(0,0,0,0.08);">
        
        <!-- HEADER BANNER -->
        <div style="background: linear-gradient(135deg, #0891b2 0%, #4b1fa7 100%); padding: 28px 20px; text-align: center; color: #ffffff;">
          <h1 style="margin: 0; font-size: 19px; font-weight: 800; letter-spacing: 0.5px; text-transform: uppercase;">ET MEDIA BUSINESS INTELLIGENCE</h1>
          <p style="margin: 6px 0 0 0; font-size: 13px; font-weight: 600; opacity: 0.95; text-transform: uppercase; letter-spacing: 0.5px;">Official Executive Delegate Pass</p>
        </div>

        <div style="padding: 26px 22px; color: #1e293b; font-size: 14px; line-height: 1.6;">
          <p style="margin-top: 0; font-size: 15px;">Dear <strong>${effectiveFullName}</strong>,</p>
          <p style="margin-bottom: 20px;">Thank you for registering for <strong>${eventName}</strong>. Your executive pass has been confirmed. Please find your pass details, scannable QR ticket, and event terms below.</p>

          <!-- DELEGATE PASS DETAILS CARD -->
          <div style="border: 1px solid #e2e8f0; border-radius: 14px; padding: 18px; background-color: #f8fafc; margin-bottom: 22px;">
            <h3 style="margin: 0 0 12px 0; color: #0891b2; font-size: 15px; font-weight: 700; border-bottom: 1px solid #cbd5e1; padding-bottom: 8px;">
              👤 Delegate Pass Details
            </h3>
            <table style="width: 100%; border-collapse: collapse; font-size: 13px; color: #334155;">
              <tr>
                <td style="padding: 6px 0; font-weight: 600; width: 38%;">Full Name:</td>
                <td style="padding: 6px 0; color: #0f172a; font-weight: 700;">${effectiveFullName}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; font-weight: 600;">Email:</td>
                <td style="padding: 6px 0; color: #0891b2; font-weight: 600;"><a href="mailto:${userEmail}" style="color: #0891b2; text-decoration: none;">${userEmail}</a></td>
              </tr>
              <tr>
                <td style="padding: 6px 0; font-weight: 600;">Pass Category:</td>
                <td style="padding: 6px 0;">
                  <span style="display: inline-block; background-color: #0891b2; color: #ffffff; padding: 2px 10px; border-radius: 9999px; font-size: 12px; font-weight: 700;">
                    ${regCategory}
                  </span>
                </td>
              </tr>
              <tr>
                <td style="padding: 6px 0; font-weight: 600;">Event / Summit:</td>
                <td style="padding: 6px 0; font-weight: 700; color: #0f172a;">${eventName}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; font-weight: 600;">Pass ID:</td>
                <td style="padding: 6px 0; font-family: monospace; font-weight: 700; color: #4b1fa7;">${regId}</td>
              </tr>
              ${data.awardNomination === "Yes" ? `
              <tr style="border-top: 1px dashed #cbd5e1;">
                <td style="padding: 6px 0; font-weight: 600; color: #b45309;">Award Nomination:</td>
                <td style="padding: 6px 0; font-weight: 700; color: #b45309;">
                  🏆 ${data.awardCategory || "Executive Leadership Award"} ${data.awardTeamCategory ? `(${data.awardTeamCategory})` : ""}
                </td>
              </tr>
              ` : ""}
            </table>
          </div>

          <!-- PAYMENT BREAKDOWN CARD -->
          ${payAmount > 0 ? `
          <div style="border: 1px solid #e2e8f0; border-radius: 14px; padding: 18px; background-color: #f8fafc; margin-bottom: 22px;">
            <h3 style="margin: 0 0 12px 0; color: #0891b2; font-size: 15px; font-weight: 700; border-bottom: 1px solid #cbd5e1; padding-bottom: 8px;">
              🧾 Payment Summary
            </h3>
            <table style="width: 100%; border-collapse: collapse; font-size: 13px; color: #334155;">
              <tr>
                <td style="padding: 6px 0; font-weight: 600; width: 45%;">Delegate Pass Fee:</td>
                <td style="padding: 6px 0; font-weight: 700; color: #0f172a;">${(data.passPrice !== undefined && Number(data.passPrice) === 0) ? "FREE / Complimentary (₹0)" : `₹${(data.passPrice !== undefined ? data.passPrice : payAmount).toLocaleString("en-IN")}`}</td>
              </tr>
              ${data.awardNomination === "Yes" ? `
              <tr>
                <td style="padding: 6px 0; font-weight: 600;">Individual Award Fee:</td>
                <td style="padding: 6px 0; font-weight: 700; color: #b45309;">${(data.awardNominationFee || 0) > 0 ? `₹${(data.awardNominationFee || 0).toLocaleString("en-IN")}` : "FREE / Complimentary (₹0)"}</td>
              </tr>
              ` : ""}
              ${data.teamAwardNomination === "Yes" ? `
              <tr>
                <td style="padding: 6px 0; font-weight: 600;">Team Award Fee:</td>
                <td style="padding: 6px 0; font-weight: 700; color: #1d4ed8;">${(data.teamAwardFee || 0) > 0 ? `₹${(data.teamAwardFee || 0).toLocaleString("en-IN")}` : "FREE / Complimentary (₹0)"}</td>
              </tr>
              ` : ""}
              ${data.orgAwardNomination === "Yes" ? `
              <tr>
                <td style="padding: 6px 0; font-weight: 600;">Organization Award Fee:</td>
                <td style="padding: 6px 0; font-weight: 700; color: #7e22ce;">${(data.orgAwardFee || 0) > 0 ? `₹${(data.orgAwardFee || 0).toLocaleString("en-IN")}` : "FREE / Complimentary (₹0)"}</td>
              </tr>
              ` : ""}
              ${(data.discountAmount || 0) > 0 ? `
              <tr>
                <td style="padding: 6px 0; font-weight: 600;">Discount (${coupon}):</td>
                <td style="padding: 6px 0; font-weight: 700; color: #16a34a;">- ₹${(data.discountAmount || 0).toLocaleString("en-IN")}</td>
              </tr>
              ` : ""}
              <tr style="border-top: 1px dashed #cbd5e1;">
                <td style="padding: 8px 0; font-weight: 800; font-size: 14px; color: #0891b2;">Total Paid Amount:</td>
                <td style="padding: 8px 0; font-weight: 800; font-size: 15px; color: #0891b2;">₹${payAmount.toLocaleString("en-IN")}</td>
              </tr>
              <tr>
                <td style="padding: 4px 0; font-weight: 600; font-size: 11px; color: #64748b;">Transaction ID:</td>
                <td style="padding: 4px 0; font-family: monospace; font-size: 11px; color: #64748b;">${payId}</td>
              </tr>
            </table>
          </div>
          ` : ""}

          <!-- SCANNABLE QR CODE SECTION -->
          ${qrCodeBuffer ? `
          <div style="text-align: center; border: 2px dashed #0891b2; border-radius: 16px; padding: 20px; background-color: #f0fdf4; margin-bottom: 25px;">
            <h4 style="margin: 0 0 6px 0; color: #0f172a; font-size: 15px; font-weight: 800;">📱 SCANNABLE ENTRY PASS QR CODE</h4>
            <p style="margin: 0 0 14px 0; color: #64748b; font-size: 12px;">Present this QR code or Pass ID at the summit registration desk for fast-track badge collection and venue entry.</p>
            <img src="cid:delegate-qrcode" alt="Registration QR Code" style="width: 170px; height: 170px; display: block; margin: 0 auto; border: 3px solid #0891b2; border-radius: 12px; padding: 8px; background-color: #ffffff; box-shadow: 0 4px 12px rgba(0,0,0,0.08);" />
            <p style="margin: 10px 0 0 0; font-family: monospace; font-size: 12px; font-weight: 700; color: #0891b2;">Pass ID: ${regId}</p>
            <div style="margin-top: 14px;">
              <a href="${baseUrl}/verify-pass/${encodeURIComponent(regId)}" target="_blank" style="display: inline-block; background: linear-gradient(135deg, #0891b2 0%, #4b1fa7 100%); color: #ffffff; padding: 10px 20px; border-radius: 10px; font-weight: 800; font-size: 12px; text-decoration: none; box-shadow: 0 4px 12px rgba(8, 145, 178, 0.25);">
                🎟️ VIEW / VERIFY OFFICIAL PASS
              </a>
            </div>
          </div>
          ` : ""}

          <!-- PERSONALIZED "I'M ATTENDING" POSTER (same design as the active Register Promotion Bar template) -->
          <div style="border: 2px solid ${promoStyle.primary}; border-radius: 18px; padding: 22px 18px; background: #ffffff; margin-bottom: 25px; text-align: center;">
            <div style="display: inline-block; background: linear-gradient(135deg, ${promoStyle.primary} 0%, ${promoStyle.secondary} 100%); color: #ffffff; padding: 6px 16px; border-radius: 9999px; font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 10px;">
              🎉 Your personalized "I'm Attending" poster is ready
            </div>
            <h3 style="margin: 0 0 6px 0; color: #0f172a; font-size: 17px; font-weight: 900; text-transform: uppercase;">
              I'M ATTENDING ${eventName}
            </h3>
            <p style="margin: 0 0 10px 0; color: #475569; font-size: 13px; line-height: 1.5;">
              Your official poster with your name, designation and company is ready in this event's poster design. Open it to add your photo, download it and share it on LinkedIn, WhatsApp, Instagram, Facebook and X.
            </p>
            <p style="margin: 0 0 2px 0; color: #0f172a; font-size: 14px; font-weight: 900; text-transform: uppercase;">${effectiveFullName}</p>
            <p style="margin: 0 0 4px 0; color: #475569; font-size: 12px;">${[regDesig, regOrg].filter(Boolean).join(" · ")}</p>

            <!-- ONE-CLICK ACTION BUTTONS -->
            <div style="margin-top: 14px;">
              <a href="${posterUrl}" target="_blank" style="display: inline-block; background: ${promoStyle.primary}; color: #ffffff; padding: 12px 26px; border-radius: 12px; font-weight: 800; font-size: 13px; text-decoration: none; box-shadow: 0 4px 14px rgba(0, 168, 107, 0.35); text-transform: uppercase; margin-bottom: 12px;">
                ⬇️ VIEW & DOWNLOAD MY POSTER
              </a>
              <div style="font-size: 12px; color: #64748b; margin-top: 4px;">
                <span style="font-weight: 700; color: #1e293b;">Direct Social Share:</span><br/>
                <a href="https://api.whatsapp.com/send?text=${encodeURIComponent(`I am attending ${eventName}! Join me: ${eventPageUrl}`)}" target="_blank" style="display: inline-block; background-color: #25D366; color: #ffffff; padding: 5px 12px; border-radius: 8px; font-weight: 700; text-decoration: none; margin: 4px 2px; font-size: 11px;">WhatsApp</a>
                <a href="https://www.instagram.com/" target="_blank" style="display: inline-block; background: linear-gradient(45deg, #833AB4, #FD1D1D, #F77737); color: #ffffff; padding: 5px 12px; border-radius: 8px; font-weight: 700; text-decoration: none; margin: 4px 2px; font-size: 11px;">Instagram</a>
                <a href="https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(eventPageUrl)}" target="_blank" style="display: inline-block; background-color: #0A66C2; color: #ffffff; padding: 5px 12px; border-radius: 8px; font-weight: 700; text-decoration: none; margin: 4px 2px; font-size: 11px;">LinkedIn</a>
                <a href="https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(eventPageUrl)}" target="_blank" style="display: inline-block; background-color: #1877F2; color: #ffffff; padding: 5px 12px; border-radius: 8px; font-weight: 700; text-decoration: none; margin: 4px 2px; font-size: 11px;">Facebook</a>
                <a href="https://twitter.com/intent/tweet?text=${encodeURIComponent(`I am excited to attend ${eventName}!`)}&url=${encodeURIComponent(eventPageUrl)}" target="_blank" style="display: inline-block; background-color: #0f172a; color: #ffffff; padding: 5px 12px; border-radius: 8px; font-weight: 700; text-decoration: none; margin: 4px 2px; font-size: 11px;">X (Twitter)</a>
              </div>
            </div>
          </div>

          <!-- TERMS & CONDITIONS SECTION -->
          <div style="border: 1px solid #e2e8f0; border-radius: 14px; padding: 18px; background-color: #f8fafc; margin-bottom: 22px;">
            <div style="border-bottom: 2px solid #0891b2; padding-bottom: 8px; margin-bottom: 12px;">
              <h3 style="margin: 0; color: #0f172a; font-size: 14px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px;">
                📋 ${termsData.title.toUpperCase()}
              </h3>
            </div>
            <p style="margin: 0 0 12px 0; font-size: 11px; color: #64748b; font-style: italic;">
              By submitting the registration form, you confirmed and agreed to the following terms and conditions:
            </p>
            
            <ol style="margin: 0; padding-left: 18px; font-size: 11px; color: #334155; line-height: 1.7;">
              ${termsHtmlList}
            </ol>
          </div>

          <p style="margin-bottom: 0; font-size: 13px; color: #475569;">Our executive delegate team will reach out with final venue timing, access badges, and summit schedule details.</p>
        </div>

        <!-- FOOTER -->
        <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 18px 20px; text-align: center; color: #64748b; font-size: 12px;">
          <p style="margin: 0; font-weight: 700; color: #1e293b;">Executive Talks Media Business Intelligence</p>
          <p style="margin: 4px 0 0 0;">Official Support Email: <a href="mailto:${smtpUser.trim()}" style="color: #0891b2; text-decoration: none; font-weight: 700;">${smtpUser.trim()}</a></p>
          <p style="margin: 4px 0 0 0;">Website: <a href="https://www.executivetalksmedia.in" style="color: #0891b2; text-decoration: none;">www.executivetalksmedia.in</a></p>
        </div>

      </div>
    `,
    attachments: qrCodeBuffer ? [
      {
        filename: `ExecutiveTalks-Pass-${regId}.png`,
        content: qrCodeBuffer,
        cid: "delegate-qrcode",
      }
    ] : [],
  };

  // 2. EMAIL TO ADMINS (REALTIME MANAGEMENT ALERT)
  const adminRecipients = Array.from(
    new Set([
      "registration@executivetalksmedia.in",
      "srikanth@executivetalksmedia.in",
      ...adminEmail.split(",").map((e) => e.trim()),
    ].filter(Boolean))
  );

  const adminMailOptions: any = {
    from: `"Executive Talks Media Registration System" <${smtpUser}>`,
    replyTo: userEmail,
    to: adminRecipients.join(", "),
    subject: dynamicAdminSubject,
    text: `
NEW DELEGATE REGISTRATION RECEIVED

Delegate Details:
- Name: ${effectiveFullName}
- Email: ${userEmail}
- Phone: ${regPhone}
- Designation: ${regDesig}
- Organization: ${regOrg}
- City: ${regCity}, ${regCountry}
- Target City: ${regTargetCity}
- Referral Source: ${regReferral}

Event & Pass Tier:
- Summit: ${eventName}
- Pass Category: ${regCategory}
- Registration ID: ${regId}
- Invoice Number: ${invoiceNo}

Payment & Billing:
- Payment Status: ${payStatus}
- Amount Paid: ₹${payAmount.toLocaleString("en-IN")}
- Payment ID: ${payId}
- Razorpay Order ID: ${razorpayOrderId}
- Coupon Applied: ${coupon}
- Timestamp: ${regDate}

Pass Token ID: ${regId}
Admin Gate Scanner: ${adminScannerUrl}
Admin Portal Login: ${adminLoginUrl}
`,
    html: `
      <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 620px; margin: 0 auto; border: 1px solid #cbd5e1; border-radius: 16px; background-color: #ffffff; overflow: hidden; box-shadow: 0 4px 20px rgba(0,0,0,0.06);">
        
        <div style="background: linear-gradient(135deg, #0f172a 0%, #1e1b4b 100%); padding: 24px; text-align: left; color: #ffffff; border-bottom: 3px solid #0891b2;">
          <span style="background-color: #0891b2; color: #ffffff; padding: 4px 10px; border-radius: 9999px; font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px;">
            NEW DELEGATE REGISTRATION ALERT
          </span>
          <h2 style="margin: 10px 0 4px 0; font-size: 20px; font-weight: 800; color: #ffffff;">${effectiveFullName}</h2>
          <p style="margin: 0; font-size: 13px; color: #94a3b8;">${regDesig} · <strong style="color: #e2e8f0;">${regOrg}</strong></p>
        </div>

        <div style="padding: 24px; color: #1e293b; font-size: 13px; line-height: 1.6;">
          <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 18px; margin-bottom: 20px;">
            <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
              <tr>
                <td style="padding: 6px 0; color: #64748b; width: 38%;">Event Summit:</td>
                <td style="padding: 6px 0; color: #0f172a; font-weight: 700;">${eventName}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Registration ID:</td>
                <td style="padding: 6px 0; font-family: monospace; font-weight: 700; color: #0891b2;">${regId}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Invoice No:</td>
                <td style="padding: 6px 0; font-family: monospace; font-weight: 700; color: #0f172a;">${invoiceNo}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Pass Tier & Value:</td>
                <td style="padding: 6px 0; font-weight: 700; color: #4b1fa7;">
                  ${regCategory} (Base: ₹${(data.passPrice || taxableBase).toLocaleString("en-IN")})
                </td>
              </tr>
              ${data.awardNomination === "Yes" ? `
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Award Nomination:</td>
                <td style="padding: 6px 0; font-weight: 700; color: #b45309;">
                  🏆 ${data.awardCategory || "Executive Leadership Award"} ${data.awardTeamCategory ? `(${data.awardTeamCategory})` : ""} — Fee: ${(data.awardNominationFee || 0) > 0 ? `₹${(data.awardNominationFee || 0).toLocaleString("en-IN")}` : "FREE / Complimentary (₹0)"}
                </td>
              </tr>
              ` : ""}
              ${(data.discountAmount || 0) > 0 ? `
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Discount (${coupon}):</td>
                <td style="padding: 6px 0; font-weight: 700; color: #16a34a;">- ₹${(data.discountAmount || 0).toLocaleString("en-IN")}</td>
              </tr>
              ` : ""}
              <tr>
                <td style="padding: 6px 0; color: #64748b;">GST (18%):</td>
                <td style="padding: 6px 0; font-weight: 700; color: #0f172a;">+ ₹${(data.gstAmount || gstTotal).toLocaleString("en-IN")}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Payment Status & Total:</td>
                <td style="padding: 6px 0;">
                  <span style="background-color: ${payStatus.toLowerCase() === "paid" ? "#d1fae5" : "#dbeafe"}; color: ${payStatus.toLowerCase() === "paid" ? "#065f46" : "#1e40af"}; padding: 3px 9px; border-radius: 6px; font-size: 11px; font-weight: 800; text-transform: uppercase;">
                    ${payStatus} — Total Paid: ₹${payAmount.toLocaleString("en-IN")}
                  </span>
                </td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Delegate Email:</td>
                <td style="padding: 6px 0; font-weight: 600;"><a href="mailto:${userEmail}" style="color: #0891b2; text-decoration: none;">${userEmail}</a></td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Contact Phone:</td>
                <td style="padding: 6px 0; font-weight: 600;">${regPhone}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">City & Location:</td>
                <td style="padding: 6px 0;">${regCity}, ${regCountry} (Target: ${regTargetCity})</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Payment ID:</td>
                <td style="padding: 6px 0; font-family: monospace;">${payId}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">Registered At:</td>
                <td style="padding: 6px 0; color: #64748b;">${regDate}</td>
              </tr>
            </table>
          </div>

          <div style="text-align: center; margin-top: 20px;">
            <a href="${adminScannerUrl}" style="display: inline-block; background-color: #0891b2; color: #ffffff; padding: 10px 18px; border-radius: 10px; font-weight: 700; text-decoration: none; font-size: 13px; margin-right: 8px;">
              🎟️ Open Admin Scanner
            </a>
            <a href="${adminLoginUrl}" style="display: inline-block; background-color: #0f172a; color: #ffffff; padding: 10px 18px; border-radius: 10px; font-weight: 700; text-decoration: none; font-size: 13px;">
              ⚡ Open Admin Portal
            </a>
          </div>
        </div>

        <div style="background-color: #f1f5f9; padding: 12px; text-align: center; color: #64748b; font-size: 11px; border-top: 1px solid #e2e8f0;">
          Executive Talks Media Business Intelligence Realtime Alert System
        </div>
      </div>
    `,
  };

  // ⚡ INSTANT PARALLEL DISPATCH: Transmit user pass and admin notification simultaneously via warm connection pool
  const [userResult, adminResult] = await Promise.allSettled([
    mailTransporter.sendMail(userMailOptions).then((userInfo) => {
      console.log(`[Nodemailer] ⚡ Delegate pass sent immediately to ${userEmail} (${userInfo.messageId})`);
      return true;
    }).catch((userErr: any) => {
      console.error(`[Nodemailer] Error sending registration pass to ${userEmail}:`, userErr.message);
      return false;
    }),
    mailTransporter.sendMail(adminMailOptions).then((adminInfo) => {
      console.log(`[Nodemailer] Admin registration alert sent to ${adminRecipients.join(", ")} (${adminInfo.messageId})`);
      return true;
    }).catch((adminErr: any) => {
      console.error(`[Nodemailer] Error sending admin registration alert:`, adminErr.message);
      return false;
    }),
  ]);

  const userSent = userResult.status === "fulfilled" && userResult.value === true;
  const adminSent = adminResult.status === "fulfilled" && adminResult.value === true;

  return userSent || adminSent;
}

// Helper: Free Registration Application Notification (Applicant & Admin Alerts)
async function sendFreeApplicationNotificationEmails(data: {
  registrationId: string;
  fullName: string;
  firstName?: string;
  lastName?: string;
  email: string;
  phone: string;
  organization: string;
  designation: string;
  city?: string;
  country?: string;
  industry?: string;
  linkedinUrl?: string;
  category?: string;
  eventTitle: string;
  eventId?: string;
  reasonForAttending?: string;
  awardNomination?: string;
  awardCategory?: string;
  awardNominationFee?: number;
  teamAwardNomination?: string;
  teamAwardCategory?: string;
  teamAwardFee?: number;
  orgAwardNomination?: string;
  orgAwardCategory?: string;
  orgAwardFee?: number;
  attendingPoster?: string;
}) {
  data = escapeHtmlFields(data as any) as any; // user-supplied text is placed into HTML
  const regId = data.registrationId;
  const userEmail = data.email.trim();
  const eventName = data.eventTitle;
  const baseUrl = (process.env.PUBLIC_URL || process.env.SITE_URL || "https://www.executivetalksmedia.in").replace(/\/$/, "");

  const dynamicFreePassSubject = await getDynamicEmailSubject("free_pass_review", {
    event_name: eventName,
    delegate_name: data.fullName,
    pass_id: regId,
    category: data.category || "Complimentary VIP Pass",
    company: data.organization,
  }, `📋 Free Pass Application (Under Review): ${eventName} (${regId})`);

  // Dynamically fetch Terms & Conditions for this specific event
  const termsData = await getEventTerms(data.eventId || data.eventTitle);
  const termsPlainList = termsData.clauses
    .map((c) => `${c.num}. ${c.title}: ${c.content}`)
    .join("\n");
  const termsHtmlList = termsData.clauses
    .map(
      (c) => `<li style="${
        c.isWarning
          ? "margin-bottom: 8px; background-color: #fef2f2; border: 1px solid #fecaca; border-left: 4px solid #ef4444; border-radius: 8px; padding: 8px 10px; list-style-position: inside;"
          : "margin-bottom: 8px;"
      }">
        <strong>${c.title}:</strong> ${c.content}
      </li>`
    )
    .join("\n");

  const userMailOptions: any = {
    from: `"Executive Talks Media Business Intelligence" <${smtpUser}>`,
    replyTo: replyToEmail || supportEmail || smtpUser,
    to: userEmail,
    subject: dynamicFreePassSubject,
    text: `
Dear ${data.fullName},

Thank you for submitting your complimentary delegate pass application for ${eventName} with Executive Talks Media Business Intelligence.

APPLICATION DETAILS:
- Full Name: ${data.fullName}
- Email: ${userEmail}
- Pass Category: ${data.category || "Complimentary VIP Pass"}
- Event / Summit: ${eventName}
- Application Ref ID: ${regId}
- Status: Under Review

APPLICATION NOTICE:
Your application is currently under review by our screening committee. Once management approves your application, you will receive your official confirmation email along with your entry QR code for fast-track venue access.

${termsData.title.toUpperCase()}:
${termsPlainList}

For assistance:
registration@executivetalksmedia.in
www.executivetalksmedia.in
`,
    html: `
      <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 620px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 20px; background-color: #ffffff; overflow: hidden; box-shadow: 0 8px 24px rgba(0,0,0,0.06);">
        <div style="background: linear-gradient(135deg, #0891b2 0%, #4b1fa7 100%); padding: 26px 20px; text-align: center; color: #ffffff;">
          <h1 style="margin: 0; font-size: 19px; font-weight: 800; text-transform: uppercase;">EXECUTIVE TALKS MEDIA BUSINESS INTELLIGENCE</h1>
          <p style="margin: 6px 0 0 0; font-size: 12px; font-weight: 600; opacity: 0.95;">Complimentary Delegate Pass Application</p>
        </div>

        <div style="padding: 26px 22px; color: #1e293b; font-size: 14px; line-height: 1.6;">
          <p style="margin-top: 0; font-size: 15px;">Dear <strong>${data.fullName}</strong>,</p>
          <p style="margin-bottom: 20px;">Thank you for submitting your complimentary delegate pass application for <strong>${eventName}</strong>.</p>
          
          <!-- APPLICATION DETAILS CARD -->
          <div style="border: 1px solid #e2e8f0; border-radius: 14px; padding: 18px; background-color: #f8fafc; margin-bottom: 20px;">
            <h3 style="margin: 0 0 12px 0; color: #0891b2; font-size: 15px; font-weight: 700; border-bottom: 1px solid #cbd5e1; padding-bottom: 8px;">
              📋 Application Details
            </h3>
            <table style="width: 100%; border-collapse: collapse; font-size: 13px; color: #334155;">
              <tr>
                <td style="padding: 6px 0; font-weight: 600; width: 38%;">Full Name:</td>
                <td style="padding: 6px 0; color: #0f172a; font-weight: 700;">${data.fullName}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; font-weight: 600;">Email:</td>
                <td style="padding: 6px 0; color: #0891b2; font-weight: 600;"><a href="mailto:${userEmail}" style="color: #0891b2; text-decoration: none;">${userEmail}</a></td>
              </tr>
              <tr>
                <td style="padding: 6px 0; font-weight: 600;">Pass Category:</td>
                <td style="padding: 6px 0;">
                  <span style="display: inline-block; background-color: #e0f2fe; color: #0369a1; padding: 2px 10px; border-radius: 9999px; font-size: 12px; font-weight: 700;">
                    ${data.category || "Complimentary VIP Pass"}
                  </span>
                </td>
              </tr>
              <tr>
                <td style="padding: 6px 0; font-weight: 600;">Event / Summit:</td>
                <td style="padding: 6px 0; font-weight: 700; color: #0f172a;">${eventName}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; font-weight: 600;">Application ID:</td>
                <td style="padding: 6px 0; font-family: monospace; font-weight: 700; color: #4b1fa7;">${regId}</td>
              </tr>
            </table>
          </div>

          <!-- STATUS NOTICE BOX -->
          <div style="background-color: #f0fdf4; border: 1px solid #bbf7d0; border-left: 5px solid #22c55e; padding: 16px; border-radius: 12px; margin-bottom: 22px;">
            <p style="margin: 0; color: #166534; font-weight: 800; font-size: 14px;">
              ⏳ Status: Application Under Executive Review
            </p>
            <p style="margin: 6px 0 0 0; color: #15803d; font-size: 13px; line-height: 1.5;">
              Your application is currently under review by our screening committee. Once management approves your application, you will receive your official confirmation email along with your entry QR code for venue access.
            </p>
          </div>

          <!-- TERMS & CONDITIONS SECTION -->
          <div style="border: 1px solid #e2e8f0; border-radius: 14px; padding: 18px; background-color: #f8fafc; margin-bottom: 22px;">
            <div style="border-bottom: 2px solid #0891b2; padding-bottom: 8px; margin-bottom: 12px;">
              <h3 style="margin: 0; color: #0f172a; font-size: 14px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px;">
                📋 ${termsData.title.toUpperCase()}
              </h3>
            </div>
            <p style="margin: 0 0 12px 0; font-size: 11px; color: #64748b; font-style: italic;">
              By submitting the registration form, you confirmed and agreed to the following terms and conditions:
            </p>
            
            <ol style="margin: 0; padding-left: 18px; font-size: 11px; color: #334155; line-height: 1.7;">
              ${termsHtmlList}
            </ol>
          </div>

          <p style="margin-bottom: 0; font-size: 13px; color: #475569;">If you have any questions or require executive assistance, please feel free to reach us at <a href="mailto:${smtpUser}" style="color: #0891b2; text-decoration: none; font-weight: 600;">${smtpUser}</a>.</p>
        </div>

        <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 18px 20px; text-align: center; color: #64748b; font-size: 12px;">
          <p style="margin: 0; font-weight: 700; color: #1e293b;">Executive Talks Media Business Intelligence</p>
          <p style="margin: 4px 0 0 0;">Official Support Email: <a href="mailto:${smtpUser.trim()}" style="color: #0891b2; text-decoration: none; font-weight: 700;">${smtpUser.trim()}</a></p>
          <p style="margin: 4px 0 0 0;">Website: <a href="https://www.executivetalksmedia.in" style="color: #0891b2; text-decoration: none;">www.executivetalksmedia.in</a></p>
        </div>
      </div>
    `,
  };

  const adminRecipients = Array.from(
    new Set([
      "registration@executivetalksmedia.in",
      "srikanth@executivetalksmedia.in",
      ...adminEmail.split(",").map((e) => e.trim()),
    ].filter(Boolean))
  );

  const dynamicAdminFreePassSubject = await getDynamicEmailSubject("admin_free_pass_alert", {
    event_name: eventName,
    delegate_name: data.fullName,
    pass_id: regId,
    category: data.category || "Complimentary VIP Pass",
    company: data.organization,
  }, `🚨 [New Free Pass Application] ${data.fullName} (${data.organization}) — ${eventName}`);

  const adminMailOptions: any = {
    from: `"Executive Talks Media Alerts" <${smtpUser}>`,
    replyTo: userEmail,
    to: adminRecipients.join(", "),
    subject: dynamicAdminFreePassSubject,
    text: `
NEW FREE PASS APPLICATION RECEIVED

Applicant Details:
- Name: ${data.fullName}
- Designation: ${data.designation}
- Organization: ${data.organization}
- Email: ${userEmail}
- Phone: ${data.phone}
- City / Country: ${data.city || "N/A"}, ${data.country || "India"}
- Industry: ${data.industry || "N/A"}
- LinkedIn: ${data.linkedinUrl || "N/A"}
- Motivation: ${data.reasonForAttending || "N/A"}
${data.awardNomination === "Yes" ? `- Individual Award Nomination: ${data.awardCategory} (Fee: ₹${Number(data.awardNominationFee || 0).toLocaleString("en-IN")})\n` : ""}${data.teamAwardNomination === "Yes" ? `- Team Award Nomination: ${data.teamAwardCategory} (Fee: ₹${Number(data.teamAwardFee || 0).toLocaleString("en-IN")})\n` : ""}${data.orgAwardNomination === "Yes" ? `- Organization Award Nomination: ${data.orgAwardCategory} (Fee: ₹${Number(data.orgAwardFee || 0).toLocaleString("en-IN")})\n` : ""}${data.attendingPoster ? `- Attending Poster: ${data.attendingPoster}\n` : ""}
Event: ${eventName}
Application ID: ${regId}

Review and approve in Admin Dashboard: ${baseUrl}/admin-login
`,
    html: `
      <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #cbd5e1; border-radius: 16px; background-color: #ffffff; overflow: hidden; box-shadow: 0 4px 18px rgba(0,0,0,0.06);">
        <div style="background: linear-gradient(135deg, #1e1b4b 0%, #312e81 100%); padding: 22px; color: #ffffff; border-bottom: 3px solid #6366f1;">
          <span style="background-color: #6366f1; color: #ffffff; padding: 4px 10px; border-radius: 9999px; font-size: 11px; font-weight: 800; text-transform: uppercase;">
            FREE PASS APPLICATION (PENDING APPROVAL)
          </span>
          <h2 style="margin: 10px 0 2px 0; font-size: 19px; color: #ffffff;">${data.fullName}</h2>
          <p style="margin: 0; font-size: 13px; color: #c7d2fe;">${data.designation} · <strong>${data.organization}</strong></p>
        </div>

        <div style="padding: 22px; color: #334155; font-size: 13px; line-height: 1.6;">
          <table style="width: 100%; border-collapse: collapse; margin-bottom: 18px;">
            <tr><td style="padding: 5px 0; color: #64748b; width: 38%;">Event Summit:</td><td style="font-weight: 700; color: #0f172a;">${eventName}</td></tr>
            <tr><td style="padding: 5px 0; color: #64748b;">Application ID:</td><td style="font-family: monospace; font-weight: 700; color: #4338ca;">${regId}</td></tr>
            <tr><td style="padding: 5px 0; color: #64748b;">Official Email:</td><td><a href="mailto:${userEmail}" style="color: #0891b2; font-weight: 600; text-decoration: none;">${userEmail}</a></td></tr>
            <tr><td style="padding: 5px 0; color: #64748b;">Phone Number:</td><td style="font-weight: 600;">${data.phone}</td></tr>
            <tr><td style="padding: 5px 0; color: #64748b;">Location:</td><td>${data.city || "N/A"}, ${data.country || "India"}</td></tr>
            ${data.industry ? `<tr><td style="padding: 5px 0; color: #64748b;">Industry:</td><td>${data.industry}</td></tr>` : ""}
            ${data.linkedinUrl ? `<tr><td style="padding: 5px 0; color: #64748b;">LinkedIn:</td><td><a href="${data.linkedinUrl}" style="color: #0891b2;" target="_blank">${data.linkedinUrl}</a></td></tr>` : ""}
            ${data.reasonForAttending ? `<tr><td style="padding: 5px 0; color: #64748b;">Motivation / Reason:</td><td style="font-style: italic; color: #475569;">"${data.reasonForAttending}"</td></tr>` : ""}
            ${data.awardNomination === "Yes" ? `<tr><td style="padding: 5px 0; color: #64748b;">Individual Award:</td><td style="font-weight: 700; color: #d97706;">${data.awardCategory} (Fee: ₹${Number(data.awardNominationFee || 0).toLocaleString("en-IN")})</td></tr>` : ""}
            ${data.teamAwardNomination === "Yes" ? `<tr><td style="padding: 5px 0; color: #64748b;">Team Award:</td><td style="font-weight: 700; color: #2563eb;">${data.teamAwardCategory} (Fee: ₹${Number(data.teamAwardFee || 0).toLocaleString("en-IN")})</td></tr>` : ""}
            ${data.orgAwardNomination === "Yes" ? `<tr><td style="padding: 5px 0; color: #64748b;">Org Award:</td><td style="font-weight: 700; color: #7c3aed;">${data.orgAwardCategory} (Fee: ₹${Number(data.orgAwardFee || 0).toLocaleString("en-IN")})</td></tr>` : ""}
            ${data.attendingPoster ? `<tr><td style="padding: 5px 0; color: #64748b;">Attending Poster:</td><td style="font-weight: 600; color: #059669;">${data.attendingPoster}</td></tr>` : ""}
          </table>

          <div style="text-align: center; margin-top: 20px;">
            <a href="${baseUrl}/admin-login" style="display: inline-block; background-color: #4338ca; color: #ffffff; padding: 10px 22px; border-radius: 10px; font-weight: 700; text-decoration: none; font-size: 13px;">
              ⚡ Open Admin Dashboard to Approve / Reject
            </a>
          </div>
        </div>

        <div style="background-color: #f1f5f9; padding: 12px; text-align: center; color: #64748b; font-size: 11px; border-top: 1px solid #e2e8f0;">
          Executive Talks Media Business Intelligence Realtime Alert System
        </div>
      </div>
    `,
  };

  try {
    await Promise.allSettled([
      mailTransporter.sendMail(userMailOptions).then((info) => {
        console.log(`[Nodemailer] Free application receipt email sent to ${userEmail} (${info.messageId})`);
      }),
      mailTransporter.sendMail(adminMailOptions).then((info) => {
        console.log(`[Nodemailer] Free application admin alert sent to ${adminRecipients.join(", ")} (${info.messageId})`);
      }),
    ]);
  } catch (err: any) {
    console.error("[Nodemailer] Error sending free application notification emails:", err.message);
  }
}

async function sendPartnerConfirmationEmail(data: {
  contactPerson: string;
  email: string;
  companyName: string;
}) {
  data = escapeHtmlFields(data as any) as any; // user-supplied text is placed into HTML
  const dynamicSubject = await getDynamicEmailSubject("partner_inquiry_ack", {
    company: data.companyName,
    delegate_name: data.contactPerson,
  }, `Partnership Interest Received — Executive Talks Media Business Intelligence`);

  const mailOptions = {
    from: `"Executive Talks Media Business Intelligence" <${smtpUser.trim()}>`,
    to: data.email,
    subject: dynamicSubject,
    text: `Dear ${data.contactPerson},

Thank you for expressing your interest in partnering with Executive Talks Media Business Intelligence.
Our team will get in touch with you shortly.

We will review your requirements and discuss the available branding, sponsorship and business engagement opportunities.

We look forward to building a successful partnership with your organisation.

Regards,
Executive Talks Media Business Intelligence
partners@executivetalksmedia.in
www.executivetalksmedia.in`,
    html: `
      <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 30px; border: 1px solid #e2e8f0; border-radius: 16px; background-color: #ffffff;">
        <div style="text-align: center; padding-bottom: 20px; border-bottom: 2px solid #00AEEF;">
          <h2 style="color: #00AEEF; margin: 0; font-size: 20px;">EXECUTIVE TALKS MEDIA BUSINESS INTELLIGENCE</h2>
          <p style="color: #4B1FA7; font-weight: bold; margin-top: 5px; font-size: 13px;">Strategic Partnerships & Business Development</p>
        </div>
        <div style="padding: 25px 0; color: #334155; line-height: 1.6; font-size: 15px;">
          <p>Dear <strong>${data.contactPerson}</strong>,</p>
          <p>Thank you for expressing your interest in partnering with <strong>Executive Talks Media Business Intelligence</strong>.</p>
          <p style="background-color: #f0fdf4; border-left: 4px solid #22c55e; padding: 12px 16px; color: #166534; font-weight: 600; border-radius: 8px;">
            🤝 Our team will get in touch with you shortly.
          </p>
          <p>We will review your requirements and discuss the available branding, sponsorship and business engagement opportunities.</p>
          <p>We look forward to building a successful partnership with your organisation.</p>
        </div>
        <div style="border-top: 1px solid #e2e8f0; padding-top: 20px; color: #64748b; font-size: 13px;">
          <p style="margin: 0; font-weight: bold; color: #1e293b;">Regards,</p>
          <p style="margin: 2px 0; font-weight: bold; color: #0f172a;">Executive Talks Media Business Intelligence</p>
          <p style="margin: 4px 0 0 0;"><a href="mailto:partners@executivetalksmedia.in" style="color: #00AEEF; text-decoration: none;">partners@executivetalksmedia.in</a></p>
          <p style="margin: 2px 0 0 0;"><a href="https://www.executivetalksmedia.in" style="color: #00AEEF; text-decoration: none;">www.executivetalksmedia.in</a></p>
        </div>
      </div>
    `,
  };

  try {
    const info = await mailTransporter.sendMail(mailOptions);
    console.log(`[Nodemailer] Partner confirmation email sent to ${data.email} (${info.messageId})`);
    return true;
  } catch (err: any) {
    console.error(`[Nodemailer] Error sending partner email to ${data.email}:`, err.message);
    return false;
  }
}

async function sendPartnerAdminNotificationEmail(data: {
  id: string;
  company_name: string;
  website?: string;
  industry: string;
  location: string;
  contact_person: string;
  designation: string;
  email: string;
  phone: string;
  partnership_type: string;
  message?: string;
}) {
  data = escapeHtmlFields(data as any) as any; // user-supplied text is placed into HTML
  const dynamicSubject = await getDynamicEmailSubject("admin_partner_alert", {
    company: data.company_name,
    delegate_name: data.contact_person,
    pass_id: data.id,
  }, `🤝 New Partner Proposal Submitted: ${data.company_name} (${data.id})`);

  const mailOptions = {
    from: `"Executive Talks Media Business Intelligence" <${smtpUser.trim()}>`,
    to: adminEmail,
    subject: dynamicSubject,
    text: `New Partner Application Received:
    
- Submission ID: ${data.id}
- Company Name: ${data.company_name}
- Website: ${data.website || "N/A"}
- Industry: ${data.industry}
- Location: ${data.location}
- Contact Person: ${data.contact_person}
- Designation: ${data.designation}
- Email: ${data.email}
- Phone: ${data.phone}
- Partnership Type: ${data.partnership_type}
- Proposal Message: ${data.message || "N/A"}
`,
    html: `
      <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 650px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 16px; background-color: #ffffff; overflow: hidden; box-shadow: 0 4px 20px rgba(0,0,0,0.05);">
        <div style="background: linear-gradient(135deg, #00AEEF 0%, #4B1FA7 100%); padding: 25px; text-align: center; color: #ffffff;">
          <h2 style="margin: 0; font-size: 20px; font-weight: 800;">🤝 NEW PARTNER PROPOSAL SUBMITTED</h2>
          <p style="margin: 5px 0 0 0; font-size: 13px; opacity: 0.9;">Executive Talks Media Strategic Partnerships & Alliances Portal</p>
        </div>
        <div style="padding: 25px; color: #334155; font-size: 14px; line-height: 1.6;">
          <table style="width: 100%; border-collapse: collapse;">
            <tr><td style="padding: 8px 0; font-weight: bold; width: 35%;">Company Name:</td><td style="padding: 8px 0; font-weight: 700; color: #00AEEF;">${data.company_name}</td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Website:</td><td style="padding: 8px 0;">${data.website ? `<a href="${data.website}" style="color: #00AEEF;">${data.website}</a>` : "N/A"}</td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Industry:</td><td style="padding: 8px 0;">${data.industry}</td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Location:</td><td style="padding: 8px 0;">${data.location}</td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Contact Person:</td><td style="padding: 8px 0; font-weight: 700;">${data.contact_person}</td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Designation:</td><td style="padding: 8px 0;">${data.designation}</td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Email:</td><td style="padding: 8px 0;"><a href="mailto:${data.email}" style="color: #00AEEF; font-weight: bold;">${data.email}</a></td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Phone:</td><td style="padding: 8px 0;">${data.phone}</td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Partnership Type:</td><td style="padding: 8px 0;"><span style="background-color: #f0fdf4; border: 1px solid #bbf7d0; color: #166534; padding: 4px 10px; border-radius: 9999px; font-weight: bold; font-size: 12px;">${data.partnership_type}</span></td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold; vertical-align: top;">Proposal Message:</td><td style="padding: 8px 0; background-color: #f8fafc; border-radius: 8px; padding: 12px; font-size: 13px;">${data.message ? data.message.replace(/\n/g, "<br/>") : "N/A"}</td></tr>
          </table>
        </div>
        <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 15px; text-align: center; color: #64748b; font-size: 12px;">
          Received via Executive Talks Media Partner Portal · Admin Notification to ${adminEmail}
        </div>
      </div>
    `,
  };

  try {
    const info = await mailTransporter.sendMail(mailOptions);
    console.log(`[Nodemailer] Partner admin alert sent to ${adminEmail} (${info.messageId})`);
    return true;
  } catch (err: any) {
    console.error(`[Nodemailer] Error sending partner admin alert:`, err.message);
    return false;
  }
}

async function sendContactAdminNotificationEmail(data: {
  id: string;
  name: string;
  email: string;
  phone?: string;
  enquiryType?: string;
  message: string;
  submittedAt?: string;
}) {
  data = escapeHtmlFields(data as any) as any; // user-supplied text is placed into HTML
  const dynamicSubject = await getDynamicEmailSubject("admin_contact_enquiry", {
    delegate_name: data.name,
    category: data.enquiryType || "General",
  }, `📩 New Contact Enquiry: ${data.name} (${data.enquiryType || "General"})`);

  const mailOptions = {
    from: `"Executive Talks Media Business Intelligence" <${smtpUser.trim()}>`,
    to: adminEmail,
    subject: dynamicSubject,
    text: `New Contact Form Enquiry Received:
    
- Reference ID: ${data.id}
- Sender Name: ${data.name}
- Email Address: ${data.email}
- Phone Number: ${data.phone || "N/A"}
- Enquiry Category: ${data.enquiryType || "General Enquiry"}
- Submitted Message: ${data.message}
- Timestamp: ${data.submittedAt || new Date().toISOString()}
`,
    html: `
      <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 650px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 16px; background-color: #ffffff; overflow: hidden; box-shadow: 0 4px 20px rgba(0,0,0,0.05);">
        <div style="background: linear-gradient(135deg, #0891b2 0%, #4b1fa7 100%); padding: 25px; text-align: center; color: #ffffff;">
          <h2 style="margin: 0; font-size: 20px; font-weight: 800;">📩 NEW CONTACT ENQUIRY RECEIVED</h2>
          <p style="margin: 5px 0 0 0; font-size: 13px; opacity: 0.9;">Executive Talks Media Executive Advisory Desk</p>
        </div>
        <div style="padding: 25px; color: #334155; font-size: 14px; line-height: 1.6;">
          <table style="width: 100%; border-collapse: collapse;">
            <tr><td style="padding: 8px 0; font-weight: bold; width: 35%;">Sender Name:</td><td style="padding: 8px 0; font-weight: 700; color: #0f172a;">${data.name}</td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Work Email:</td><td style="padding: 8px 0;"><a href="mailto:${data.email}" style="color: #0891b2; font-weight: bold;">${data.email}</a></td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Phone Number:</td><td style="padding: 8px 0;">${data.phone || "N/A"}</td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Enquiry Type:</td><td style="padding: 8px 0;"><span style="background-color: #eff6ff; border: 1px solid #bfdbfe; color: #1e40af; padding: 4px 10px; border-radius: 9999px; font-weight: bold; font-size: 12px;">${data.enquiryType || "General Enquiry"}</span></td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold; vertical-align: top;">Enquiry Message:</td><td style="padding: 8px 0; background-color: #f8fafc; border-radius: 8px; padding: 12px; font-size: 13px;">${data.message.replace(/\n/g, "<br/>")}</td></tr>
          </table>
        </div>
        <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 15px; text-align: center; color: #64748b; font-size: 12px;">
          Received via Executive Talks Media Contact Form · Admin Notification to ${adminEmail}
        </div>
      </div>
    `,
  };

  try {
    const info = await mailTransporter.sendMail(mailOptions);
    console.log(`[Nodemailer] Contact admin alert sent to ${adminEmail} (${info.messageId})`);
    return true;
  } catch (err: any) {
    console.error(`[Nodemailer] Error sending contact admin alert:`, err.message);
    return false;
  }
}

async function sendContactUserConfirmationEmail(data: {
  id: string;
  name: string;
  email: string;
  phone?: string;
  enquiryType?: string;
  message: string;
  submittedAt?: string;
}) {
  data = escapeHtmlFields(data as any) as any; // user-supplied text is placed into HTML
  const dynamicSubject = `Thank You for Contacting Executive Talks Media Business Intelligence [Ref: ${data.id}]`;

  const mailOptions = {
    from: `"Executive Talks Media Business Intelligence" <${smtpUser.trim()}>`,
    to: data.email.trim(),
    subject: dynamicSubject,
    text: `Dear ${data.name},

Thank you for contacting Executive Talks Media Business Intelligence.

We have received your enquiry regarding "${data.enquiryType || "General Advisory"}" [Reference: ${data.id}].
Our executive advisory desk will review your requirements and get back to you shortly.

Summary of your submission:
- Reference ID: ${data.id}
- Full Name: ${data.name}
- Email: ${data.email}
- Phone: ${data.phone || "N/A"}
- Enquiry Category: ${data.enquiryType || "General Advisory"}

For urgent assistance, feel free to reach out to us directly at registration@executivetalksmedia.in or info@executivetalksmedia.in.

Warm regards,
Executive Talks Media Business Intelligence
Conference & Corporate Relations Desk
Website: https://www.executivetalksmedia.in
`,
    html: `
      <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 650px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 16px; background-color: #ffffff; overflow: hidden; box-shadow: 0 4px 20px rgba(0,0,0,0.05);">
        <div style="background: linear-gradient(135deg, #0284c7 0%, #3b82f6 50%, #6366f1 100%); padding: 30px; text-align: center; color: #ffffff;">
          <h1 style="margin: 0; font-size: 22px; font-weight: 800; letter-spacing: -0.02em;">Executive Talks Media</h1>
          <p style="margin: 6px 0 0 0; font-size: 13px; opacity: 0.95; font-weight: 500;">Business Intelligence & Leadership Summits</p>
        </div>
        <div style="padding: 30px; color: #334155; font-size: 14px; line-height: 1.6;">
          <p style="font-size: 16px; font-weight: 700; color: #0f172a; margin-top: 0;">Dear ${data.name},</p>
          <p>Thank you for reaching out to <strong>Executive Talks Media Business Intelligence</strong>. We have received your inquiry and our team is currently reviewing your details.</p>
          
          <div style="background-color: #f8fafc; border-left: 4px solid #0284c7; border-radius: 8px; padding: 16px 20px; margin: 20px 0;">
            <p style="margin: 0 0 10px 0; font-weight: 700; color: #0f172a; font-size: 13px; text-transform: uppercase; letter-spacing: 0.05em;">Submission Details</p>
            <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
              <tr><td style="padding: 4px 0; color: #64748b; width: 35%;">Reference ID:</td><td style="padding: 4px 0; font-weight: 600; color: #0f172a;">${data.id}</td></tr>
              <tr><td style="padding: 4px 0; color: #64748b;">Enquiry Category:</td><td style="padding: 4px 0; font-weight: 600; color: #0284c7;">${data.enquiryType || "General Advisory"}</td></tr>
              <tr><td style="padding: 4px 0; color: #64748b;">Submitted Date:</td><td style="padding: 4px 0; font-weight: 500;">${new Date().toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" })}</td></tr>
            </table>
          </div>

          <p>An executive coordinator from our relations team will connect with you shortly regarding your requirements.</p>
          
          <div style="margin-top: 30px; padding-top: 20px; border-top: 1px solid #f1f5f9;">
            <p style="margin: 0; font-weight: 700; color: #0f172a;">Warm regards,</p>
            <p style="margin: 4px 0 0 0; color: #64748b; font-size: 13px;">Executive Advisory Desk<br/><strong>Executive Talks Media Business Intelligence</strong><br/>Email: <a href="mailto:registration@executivetalksmedia.in" style="color: #0284c7;">registration@executivetalksmedia.in</a></p>
          </div>
        </div>
        <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 15px; text-align: center; color: #94a3b8; font-size: 11px;">
          © ${new Date().getFullYear()} Executive Talks Media Business Intelligence. All rights reserved.
        </div>
      </div>
    `,
  };

  try {
    const info = await mailTransporter.sendMail(mailOptions);
    console.log(`[Nodemailer] Contact user confirmation email sent to ${data.email} (${info.messageId})`);
    return true;
  } catch (err: any) {
    console.error(`[Nodemailer] Error sending contact user confirmation:`, err.message);
    return false;
  }
}

async function sendJobApplicationAdminNotificationEmail(data: {
  id: string;
  job_id: string;
  job_title: string;
  name: string;
  email: string;
  phone: string;
  experience: string;
  resume_url: string;
  portfolio_url?: string;
  created_at?: string;
}) {
  data = escapeHtmlFields(data as any) as any; // user-supplied text is placed into HTML
  const mailOptions = {
    from: `"Executive Talks Media Business Intelligence" <${smtpUser.trim()}>`,
    to: adminEmail,
    subject: unescapeHtmlText(`💼 New Candidate Job Application: ${data.name} for ${data.job_title}`),
    text: `New Candidate Job Application Received:
    
- Application ID: ${data.id}
- Job Title: ${data.job_title} (${data.job_id})
- Candidate Name: ${data.name}
- Email Address: ${data.email}
- Phone Number: ${data.phone}
- Relevant Experience: ${data.experience}
- Portfolio / LinkedIn URL: ${data.portfolio_url || "N/A"}
- Resume Document Attached / Provided.
`,
    html: `
      <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 650px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 16px; background-color: #ffffff; overflow: hidden; shadow: 0 4px 20px rgba(0,0,0,0.05);">
        <div style="background: linear-gradient(135deg, #10b981 0%, #0891b2 100%); padding: 25px; text-align: center; color: #ffffff;">
          <h2 style="margin: 0; font-size: 20px; font-weight: 800;">💼 NEW JOB APPLICATION RECEIVED</h2>
          <p style="margin: 5px 0 0 0; font-size: 13px; opacity: 0.9;">Executive Talks Media Careers & Talent Acquisition Portal</p>
        </div>
        <div style="padding: 25px; color: #334155; font-size: 14px; line-height: 1.6;">
          <table style="width: 100%; border-collapse: collapse;">
            <tr><td style="padding: 8px 0; font-weight: bold; width: 35%;">Position Applied:</td><td style="padding: 8px 0; font-weight: 700; color: #059669;">${data.job_title}</td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Candidate Name:</td><td style="padding: 8px 0; font-weight: 700; color: #0f172a;">${data.name}</td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Work Email:</td><td style="padding: 8px 0;"><a href="mailto:${data.email}" style="color: #0891b2; font-weight: bold;">${data.email}</a></td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Phone Number:</td><td style="padding: 8px 0;">${data.phone}</td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Experience Level:</td><td style="padding: 8px 0; font-weight: 600;">${data.experience}</td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Portfolio / LinkedIn:</td><td style="padding: 8px 0;">${data.portfolio_url ? `<a href="${data.portfolio_url}" style="color: #0891b2;">${data.portfolio_url}</a>` : "N/A"}</td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Resume Link:</td><td style="padding: 8px 0;">${data.resume_url.startsWith("data:") ? `<span style="color: #059669; font-weight: bold;">📄 PDF Resume Uploaded (Stored in Admin Dashboard)</span>` : `<a href="${data.resume_url}" style="color: #0891b2; font-weight: bold;">View Resume Document</a>`}</td></tr>
          </table>
        </div>
        <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 15px; text-align: center; color: #64748b; font-size: 12px;">
          Received via Executive Talks Media Careers Portal · Admin Notification to ${adminEmail}
        </div>
      </div>
    `,
  };

  try {
    const info = await mailTransporter.sendMail(mailOptions);
    console.log(`[Nodemailer] Job application admin alert sent to ${adminEmail} (${info.messageId})`);
    return true;
  } catch (err: any) {
    console.error(`[Nodemailer] Error sending job application admin alert:`, err.message);
    return false;
  }
}

async function sendMembershipAdminNotificationEmail(data: {
  id: string;
  full_name: string;
  email: string;
  phone?: string;
  designation?: string;
  company?: string;
  city?: string;
  membership_tier?: string;
  industry?: string;
  objectives?: string;
  attendance_count?: string;
  notes?: string;
  created_at?: string;
}) {
  data = escapeHtmlFields(data as any) as any; // user-supplied text is placed into HTML
  const mailOptions = {
    from: `"Executive Talks Media Business Intelligence" <${smtpUser.trim()}>`,
    to: adminEmail,
    subject: unescapeHtmlText(`👑 New Executive Membership Application: ${data.full_name} (${data.company || "C-Suite"})`),
    text: `New Executive Membership Application Received:
    
- Application Ref ID: ${data.id}
- Executive Name: ${data.full_name}
- Official Work Email: ${data.email}
- Mobile Phone: ${data.phone || "N/A"}
- Designation: ${data.designation || "N/A"}
- Organization: ${data.company || "N/A"}
- City Location: ${data.city || "N/A"}
- Membership Tier: ${data.membership_tier || "Executive Council"}
- Industry Focus: ${data.industry || "N/A"}
- Primary Objectives: ${data.objectives || "N/A"}
- Expected Attendance: ${data.attendance_count || "N/A"}
- Special Notes / Requests: ${data.notes || "N/A"}
`,
    html: `
      <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 650px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 16px; background-color: #ffffff; overflow: hidden; box-shadow: 0 4px 20px rgba(0,0,0,0.05);">
        <div style="background: linear-gradient(135deg, #4b1fa7 0%, #0891b2 100%); padding: 25px; text-align: center; color: #ffffff;">
          <h2 style="margin: 0; font-size: 20px; font-weight: 800;">👑 NEW EXECUTIVE MEMBERSHIP APPLICATION</h2>
          <p style="margin: 5px 0 0 0; font-size: 13px; opacity: 0.9;">Executive Talks Media C-Suite Leadership Advisory Desk</p>
        </div>
        <div style="padding: 25px; color: #334155; font-size: 14px; line-height: 1.6;">
          <table style="width: 100%; border-collapse: collapse;">
            <tr><td style="padding: 8px 0; font-weight: bold; width: 35%;">Executive Name:</td><td style="padding: 8px 0; font-weight: 700; color: #0f172a;">${data.full_name}</td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Official Work Email:</td><td style="padding: 8px 0;"><a href="mailto:${data.email}" style="color: #0891b2; font-weight: bold;">${data.email}</a></td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Mobile Phone:</td><td style="padding: 8px 0;">${data.phone || "N/A"}</td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Designation:</td><td style="padding: 8px 0; font-weight: 600;">${data.designation || "N/A"}</td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Organization / Company:</td><td style="padding: 8px 0; font-weight: 700; color: #4b1fa7;">${data.company || "N/A"}</td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">City & Location:</td><td style="padding: 8px 0;">${data.city || "N/A"}</td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Membership Tier:</td><td style="padding: 8px 0;"><span style="background-color: #f3e8ff; border: 1px solid #d8b4fe; color: #6b21a8; padding: 4px 10px; border-radius: 9999px; font-weight: bold; font-size: 12px;">${data.membership_tier || "Executive Council"}</span></td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Primary Industry:</td><td style="padding: 8px 0;">${data.industry || "N/A"}</td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Primary Goals:</td><td style="padding: 8px 0;">${data.objectives || "N/A"}</td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold;">Expected Attendance:</td><td style="padding: 8px 0;">${data.attendance_count || "N/A"}</td></tr>
            <tr><td style="padding: 8px 0; font-weight: bold; vertical-align: top;">Special Notes / Requests:</td><td style="padding: 8px 0; background-color: #f8fafc; border-radius: 8px; padding: 12px; font-size: 13px;">${data.notes ? data.notes.replace(/\n/g, "<br/>") : "None specified"}</td></tr>
          </table>
        </div>
        <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 15px; text-align: center; color: #64748b; font-size: 12px;">
          Received via Executive Talks Media Membership Portal · Admin Notification to ${adminEmail}
        </div>
      </div>
    `,
  };

  try {
    const info = await mailTransporter.sendMail(mailOptions);
    console.log(`[Nodemailer] Executive membership admin alert sent to ${adminEmail} (${info.messageId})`);
    return true;
  } catch (err: any) {
    console.error(`[Nodemailer] Error sending membership admin alert:`, err.message);
    return false;
  }
}

async function sendNewsletterAdminNotificationEmail(data: {
  id: string;
  email: string;
  source?: string;
}) {
  data = escapeHtmlFields(data as any) as any; // user-supplied text is placed into HTML
  const mailOptions = {
    from: `"Executive Talks Media Business Intelligence" <${smtpUser.trim()}>`,
    to: adminEmail,
    subject: `📰 New Executive Talks Newsletter Subscriber: ${data.email}`,
    text: `New Newsletter Subscriber:
- Email Address: ${data.email}
- Subscription Source: ${data.source || "Website Footer"}
`,
    html: `
      <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; background-color: #ffffff; padding: 20px;">
        <h3 style="color: #0891b2; margin-top: 0;">📰 New Executive Talks Newsletter Subscriber</h3>
        <p>A new subscriber has joined the Executive Talks distribution list:</p>
        <p style="background-color: #ecfdf5; border-left: 4px solid #10b981; padding: 10px 14px; color: #047857; font-weight: bold;">
          ${data.email} (Source: ${data.source || "Website Footer"})
        </p>
      </div>
    `,
  };

  try {
    await mailTransporter.sendMail(mailOptions);
    return true;
  } catch (err) {
    return false;
  }
}


const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
// Trust only the configured number of reverse-proxy hops (Hostinger / Nginx).
// `true` would trust a client-supplied X-Forwarded-For header, letting bots
// spoof their IP and bypass rate limits. Override with TRUST_PROXY if needed.
const trustProxySetting = (() => {
  const raw = (process.env.TRUST_PROXY || "1").trim();
  if (/^\d+$/.test(raw)) return Number(raw);
  if (raw === "false") return false;
  return raw; // e.g. "loopback, linklocal, uniquelocal" or a specific IP/CIDR list
})();
app.set("trust proxy", trustProxySetting);

const server = http.createServer(app);
const PORT = process.env.PORT || 5000;
const JWT_SECRET = (() => {
  const fromEnv = (process.env.JWT_SECRET || "").trim();
  if (fromEnv.length >= 16) return fromEnv;
  warnMissingEnv("JWT_SECRET (min 16 chars)", "Using a random per-process secret: admins must log in again after every restart.");
  return crypto.randomBytes(48).toString("hex");
})();

// Enable High-Performance Gzip/Deflate Compression (Instant loading on 2G/3G/4G/5G)
app.use(
  compression({
    level: 6,
    threshold: 512, // Compress any response larger than 512 bytes
    filter: (req: any, res: any) => {
      if (req.headers["x-no-compression"]) {
        return false;
      }
      return compression.filter(req, res);
    },
  })
);

// High-Speed In-Memory Cache for Public Read APIs
const fastApiCache = new Map<string, { expiresAt: number; data: any }>();

function getFastCache(key: string): any | null {
  const entry = fastApiCache.get(key);
  if (entry && Date.now() < entry.expiresAt) {
    return entry.data;
  }
  if (entry) {
    fastApiCache.delete(key);
  }
  return null;
}

function setFastCache(key: string, data: any, ttlSeconds: number = 60): void {
  fastApiCache.set(key, { expiresAt: Date.now() + ttlSeconds * 1000, data });
}

function invalidateFastCache(prefix?: string): void {
  if (!prefix) {
    fastApiCache.clear();
  } else {
    for (const k of fastApiCache.keys()) {
      if (k.startsWith(prefix)) {
        fastApiCache.delete(k);
      }
    }
  }
}

// --- CORS: only our own domains (plus any extra listed in CORS_ORIGINS) ---
const DEFAULT_ALLOWED_ORIGINS = [
  "https://www.executivetalksmedia.in",
  "https://executivetalksmedia.in",
  "http://localhost:5173",
  "http://localhost:5000",
  "http://localhost:8080",
  "http://127.0.0.1:5173",
];
const allowedOrigins = new Set(
  [
    ...DEFAULT_ALLOWED_ORIGINS,
    ...(process.env.CORS_ORIGINS || "").split(",").map((o) => o.trim()).filter(Boolean),
  ].map((o) => o.replace(/\/$/, "").toLowerCase())
);

function isOriginAllowed(origin: string | undefined, host?: string): boolean {
  if (!origin) return true; // same-origin navigations, server-to-server, curl
  const normalized = origin.replace(/\/$/, "").toLowerCase();
  if (allowedOrigins.has(normalized)) return true;
  // Always allow the site's own origin, whatever domain it is served on
  if (host) {
    try {
      return new URL(normalized).host === host.toLowerCase();
    } catch {
      return false;
    }
  }
  return false;
}

app.use(
  cors((req, callback) => {
    const origin = req.headers.origin;
    callback(null, {
      origin: isOriginAllowed(origin, req.headers.host) ? origin || false : false,
      methods: ["GET", "POST", "PUT", "DELETE", "PATCH"],
    });
  })
);

// --- Body size limits: large uploads only for authenticated admin tools ---
const LARGE_BODY_PATHS = ["/api/admin/", "/api/promotion-templates"];
const jsonLarge = express.json({ limit: "50mb" });
const RAZORPAY_WEBHOOK_PATH = "/api/payments/razorpay-webhook";
const jsonPublic = express.json({
  limit: "15mb", // public forms may carry a photo / resume
  // Keep the exact bytes of Razorpay webhooks: their signature is computed over the raw body
  verify: (req: any, _res, buf) => {
    if (req.originalUrl && req.originalUrl.split("?")[0] === RAZORPAY_WEBHOOK_PATH) req.rawBody = Buffer.from(buf);
  },
});
const urlencodedPublic = express.urlencoded({ limit: "2mb", extended: true });
const urlencodedLarge = express.urlencoded({ limit: "50mb", extended: true });
app.use((req, res, next) => {
  const isLarge = LARGE_BODY_PATHS.some((p) => req.path.startsWith(p)) && req.path !== "/api/admin/login";
  (isLarge ? jsonLarge : jsonPublic)(req, res, (err?: any) => {
    if (err) return next(err);
    (isLarge ? urlencodedLarge : urlencodedPublic)(req, res, next);
  });
});

// Security Middleware: Helmet HTTP Security Headers
// CSP keeps script/img/frame sources open (YouTube, Instagram, Razorpay, Google, Unsplash)
// but blocks plugins, <base> hijacking, clickjacking and mixed content.
app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: helmet.contentSecurityPolicy.dangerouslyDisableDefaultSrc,
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'self'"],
        upgradeInsecureRequests: [],
      },
    },
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: "cross-origin" },
  })
);

// Rate Limiting Middlewares
const FORM_LIMIT_PER_HOUR = Number(process.env.FORM_RATE_LIMIT) || 60;

const apiRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 1000, // Increased limit for responsive client interactions
  standardHeaders: true,
  legacyHeaders: false,
  // Signed-in admin / staff traffic (dashboard polling, bulk e-mails, imports) is not counted:
  // the token is signed with JWT_SECRET, so it cannot be faked to dodge the limit.
  // Login and public form limiters still apply separately.
  skip: (req: any) => {
    const h = String(req.headers?.authorization || "");
    if (!h.startsWith("Bearer ")) return false;
    const token = h.slice(7).trim();
    if (!token || revokedTokens.has(tokenFingerprint(token))) return false;
    try {
      jwt.verify(token, JWT_SECRET);
      return true;
    } catch {
      return false;
    }
  },
  message: { success: false, message: "Too many requests from this IP, please try again after 15 minutes." },
});

const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20, // Limit each IP to 20 auth attempts per 15 min
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many authentication attempts. Please try again after 15 minutes." },
});

// Per-account login limiter: stops distributed brute force against one admin email
const authEmailRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: any) => `login:${String(req.body?.email || "").toLowerCase().trim()}`,
  skip: (req: any) => !req.body?.email,
  validate: false,
  message: { success: false, message: "Too many login attempts for this account. Please try again after 15 minutes." },
});

// Public form submissions (contact, registration, newsletter, careers...) — anti-bot / anti-spam
const formSubmitRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: FORM_LIMIT_PER_HOUR,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many submissions from your network. Please try again later." },
});

// Auto-save drafts fire on every wizard step, so they get a higher allowance
const formDraftRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: FORM_LIMIT_PER_HOUR * 6,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many requests from your network. Please try again later." },
});

// Registration lookups by ID — prevents bots enumerating registration IDs
const registrationLookupRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many lookups. Please try again after 15 minutes." },
});

app.use("/api/", apiRateLimiter);
app.use("/api/admin/login", authRateLimiter, authEmailRateLimiter);
app.use(
  [
    "/api/contact",
    "/api/newsletter/subscribe",
    "/api/memberships",
    "/api/jobs/apply",
    "/api/upload-resume",
    "/api/partners/submit",
    "/api/events/register",
    "/api/delegate-registrations",
    "/api/registrations/start",
    "/api/registrations/free-start",
    "/api/registrations/complete-free",
    "/api/payments/create-order",
  ],
  (req, res, next) => (req.method === "POST" ? formSubmitRateLimiter(req, res, next) : next())
);
app.use(["/api/registrations/free-draft", "/api/partners/draft"], formDraftRateLimiter);
app.use(["/api/registrations/", "/api/certificate/", "/api/verify-pass/"], (req, res, next) =>
  req.method === "GET" ? registrationLookupRateLimiter(req, res, next) : next()
);

// Hide internal error details from clients on server errors (issue: err.message leaks)
app.use((req, res, next) => {
  const originalJson = res.json.bind(res);
  (res as any).json = (body: any) => {
    // Admin routes are behind authenticateAdmin, so admins still see real error details
    const isAdminRoute = req.path.startsWith("/api/admin/") && req.path !== "/api/admin/login";
    // res.locals.publicErrorMessage marks messages written for buyers on purpose (no internal details)
    if (res.statusCode >= 500 && !isAdminRoute && !res.locals.publicErrorMessage && body && typeof body === "object" && process.env.NODE_ENV !== "development") {
      if (typeof body.message === "string") {
        console.error(`[API ${res.statusCode}] ${req.method} ${req.path}: ${body.message}`);
        body = { ...body, message: "Something went wrong on our side. Please try again shortly." };
      }
      if ("error" in body) {
        body = { ...body };
        delete body.error;
      }
    }
    return originalJson(body);
  };
  next();
});

// --- Security helpers ---
function escapeHtml(value: any): any {
  if (typeof value !== "string") return value;
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Escapes every top-level string field (user-supplied data placed into HTML emails)
function escapeHtmlFields<T extends Record<string, any>>(obj: T): T {
  if (!obj || typeof obj !== "object") return obj;
  const out: any = Array.isArray(obj) ? [...obj] : { ...obj };
  for (const key of Object.keys(out)) {
    const v = out[key];
    // data: URIs (QR codes, photos) are not user-visible text and must stay intact
    // email addresses are validated separately and must stay deliverable
    if (typeof v === "string" && !v.startsWith("data:") && !/email/i.test(key)) out[key] = escapeHtml(v);
  }
  return out;
}

// Google reCAPTCHA. A token that is sent is always verified (fail-closed).
// A missing token is rejected only when RECAPTCHA_ENFORCE=true — enable that once the
// frontend renders the real Google widget (the current checkbox does not produce a token).
const recaptchaSecretKey = (process.env.RECAPTCHA_SECRET_KEY || "").trim();
const recaptchaEnforced = process.env.RECAPTCHA_ENFORCE === "true" && !!recaptchaSecretKey;
async function verifyRecaptcha(token: any, remoteIp?: string): Promise<{ ok: boolean; message: string }> {
  const hasToken = typeof token === "string" && token.trim().length > 0;
  if (!hasToken) {
    return recaptchaEnforced
      ? { ok: false, message: "Please complete the reCAPTCHA verification." }
      : { ok: true, message: "" };
  }
  if (!recaptchaSecretKey) return { ok: true, message: "" };
  try {
    const body = new URLSearchParams({ secret: recaptchaSecretKey, response: token });
    if (remoteIp) body.set("remoteip", remoteIp);
    const verifyRes = await fetch("https://www.google.com/recaptcha/api/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    const data: any = await verifyRes.json();
    if (data && data.success) return { ok: true, message: "" };
    console.warn("[reCAPTCHA] Verification failed:", data?.["error-codes"]);
    return { ok: false, message: "reCAPTCHA verification failed. Please try again." };
  } catch (err) {
    console.error("[reCAPTCHA] Server verification error:", err);
    return { ok: false, message: "Could not verify reCAPTCHA right now. Please try again." };
  }
}

// Restricts an uploaded/served file name to a single safe path segment
function safeFileName(name: any): string | null {
  if (typeof name !== "string" || !name) return null;
  const base = path.basename(name.replace(/\\/g, "/"));
  if (!base || base === "." || base === ".." || base.startsWith(".")) return null;
  if (!/^[A-Za-z0-9._\-]+$/.test(base)) return null;
  return base;
}

function isPaidOrConfirmed(reg: any): boolean {
  if (!reg) return false;
  const ps = String(reg.payment_status || "").toLowerCase();
  const st = String(reg.status || "").toLowerCase();
  return ps === "paid" || ps.startsWith("approved") || st === "confirmed" || st === "checked in" || st === "checked-in";
}

async function getRegistrationById(id: any): Promise<any | null> {
  if (!pool || !id) return null;
  const [rows]: any = await pool.query("SELECT * FROM registrations WHERE id = ? LIMIT 1", [String(id)]);
  return rows && rows.length > 0 ? rows[0] : null;
}

// Fields never returned to public (unauthenticated) callers
const PRIVATE_REGISTRATION_FIELDS = ["payment_signature", "razorpay_signature", "admin_notes", "internal_notes"];
function toPublicRegistration(reg: any): any {
  if (!reg) return reg;
  const copy = { ...reg };
  for (const f of PRIVATE_REGISTRATION_FIELDS) delete copy[f];
  return copy;
}

// --- Server-side pricing guard (prevents tampered / ₹1 payments and fake free passes) ---
// Mirrors the coupon rules used by the registration wizard (/api/registrations/calculate-payment)
// and the admin-defined coupons stored in event_payment_settings.coupons.
const MAX_PERCENT_DISCOUNT = 0.2;

async function getEventPaymentSettings(eventId: any): Promise<any | null> {
  if (!pool || !eventId) return null;
  const id = String(eventId);
  const cleanId = id.replace(/-\d+$/, "");
  try {
    const [rows]: any = await pool.query(
      "SELECT * FROM event_payment_settings WHERE event_id = ? OR event_slug = ? OR event_id = ? OR event_slug = ? LIMIT 1",
      [id, id, cleanId, cleanId]
    );
    return rows && rows.length > 0 ? rows[0] : null;
  } catch {
    return null;
  }
}

function parsePricingPlans(raw: any): any[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function lowestPlanBase(plan: any): number {
  const regular = Number(plan?.price) || 0;
  const early = Number(plan?.early_bird_price) || 0;
  return early > 0 ? Math.min(regular || early, early) : regular;
}

function findPlan(plans: any[], passName: any): any | null {
  const name = String(passName || "").trim().toLowerCase();
  if (!name) return null;
  return (
    plans.find((p) => String(p?.name || "").trim().toLowerCase() === name) ||
    plans.find((p) => String(p?.id || "").trim().toLowerCase() === name) ||
    null
  );
}

// --- Coupons: only the codes an admin created for the event (Payment config → Early Bird & Coupons) ---

function parseEventCoupons(settings: any): any[] {
  try {
    const raw = settings?.coupons;
    const list = Array.isArray(raw) ? raw : JSON.parse(raw || "[]");
    return Array.isArray(list) ? list.filter((x) => x && String(x.code || "").trim()) : [];
  } catch {
    return [];
  }
}

function couponsEnabledFor(settings: any): boolean {
  const f = settings?.coupons_enabled;
  return f === 1 || f === "1" || f === true;
}

/** Today's date in India (YYYY-MM-DD), used for coupon expiry. */
function todayIST(): string {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

function isCouponExpired(coupon: any): boolean {
  const d = String(coupon?.expiryDate || "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && d < todayIST();
}

/** The admin coupon with this code, if coupons are on for the event and the coupon is Active. */
function findEventCoupon(settings: any, code: any): any | null {
  const c = String(code || "").trim().toUpperCase();
  if (!c || !couponsEnabledFor(settings)) return null;
  return (
    parseEventCoupons(settings).find(
      (x) => String(x.code).trim().toUpperCase() === c && String(x.status || "Active") !== "Inactive"
    ) || null
  );
}

/** Discount (INR) a coupon gives on `base`: a percentage of it, or a flat amount, never more than `base`. */
function couponAmount(coupon: any, base: number): number {
  const v = Math.max(0, Number(coupon?.value) || 0);
  const amount = coupon?.type === "percentage" ? Math.round((base * Math.min(v, 100)) / 100) : Math.round(v);
  return Math.max(0, Math.min(base, amount));
}

/** Confirmed registrations of an event that used a coupon code. */
async function countCouponUses(eventIds: string[], code: string): Promise<number> {
  if (!pool) return 0;
  const ids = Array.from(new Set(eventIds.map((x) => String(x || "").trim()).filter(Boolean)));
  if (ids.length === 0) return 0;
  const [rows]: any = await pool.query(
    `SELECT COUNT(*) AS n FROM registrations
      WHERE UPPER(TRIM(coupon_applied)) = ? AND event_id IN (?)
        AND (LOWER(payment_status) = 'paid' OR LOWER(payment_status) LIKE 'approved%'
             OR LOWER(status) IN ('confirmed', 'checked in', 'checked-in'))`,
    [String(code).trim().toUpperCase(), ids]
  );
  return Number(rows?.[0]?.n) || 0;
}

/** Checks a code a buyer typed: one of the event's admin coupons, Active and not expired. */
async function validateEventCoupon(settings: any, code: any): Promise<{ coupon: any | null; message: string }> {
  const coupon = findEventCoupon(settings, code);
  if (!coupon) return { coupon: null, message: "Invalid coupon code for this event." };
  if (isCouponExpired(coupon)) return { coupon: null, message: "This coupon code has expired." };
  return { coupon, message: "" };
}

/** Largest discount (INR) the given coupon code can legitimately give on `base` (payment amount guard). */
function couponDiscountFor(code: any, base: number, settings: any): number {
  const c = String(code || "").trim().toUpperCase();
  if (!c || c === "FREE PASS") return 0;
  const coupon = findEventCoupon(settings, c);
  return coupon ? couponAmount(coupon, base) : 0;
}

/** Coupons buyers can use right now: coupons switched on, Active, not expired (code, type, value, expiry only). */
function usableCoupons(payment: any): { code: string; type: "percentage" | "flat"; value: number; expiryDate: string }[] {
  if (!payment || !couponsEnabledFor(payment)) return [];
  return parseEventCoupons(payment)
    .filter((x) => String(x.status || "Active") !== "Inactive" && !isCouponExpired(x) && Number(x.value) > 0)
    .map((x) => ({
      code: String(x.code).trim().toUpperCase(),
      type: x.type === "percentage" ? "percentage" : "flat",
      value: Number(x.value) || 0,
      expiryDate: String(x.expiryDate || ""),
    }));
}

/** Event payment settings for the public: the admin's usable coupons as public_coupons, raw list removed. */
function publicPaymentSettings(payment: any): any {
  if (!payment) return payment;
  const { coupons, ...rest } = payment;
  const list = usableCoupons(payment);
  return { ...rest, coupons: [], public_coupons: list, has_active_coupons: list.length > 0 };
}

/**
 * Returns the lowest amount (INR) a legitimate buyer could pay for this pass with this coupon.
 * Lenient on purpose (ignores GST and nomination fees) so genuine customers are never blocked.
 * Returns null when pricing is not configured (nothing to compare against).
 */
async function getMinimumLegitAmount(eventId: any, passName: any, couponApplied?: any): Promise<number | null> {
  const settings = await getEventPaymentSettings(eventId);
  if (!settings) return null;
  const plans = parsePricingPlans(settings.pricing_plans);
  const plan = findPlan(plans, passName);
  if (plan) {
    const base = lowestPlanBase(plan);
    return Math.max(0, base - couponDiscountFor(couponApplied, base, settings));
  }
  // Pass not in the plan list (e.g. complimentary pass + paid nomination): use the cheapest configured fee
  const candidates = [
    ...plans.map(lowestPlanBase),
    Number(settings.award_nomination_fee) || 0,
    Number(settings.free_award_nomination_fee) || 0,
    Number(settings.team_award_nomination_fee) || 0,
    Number(settings.free_team_award_nomination_fee) || 0,
    Number(settings.org_award_nomination_fee) || 0,
    Number(settings.free_org_award_nomination_fee) || 0,
  ].filter((n) => n > 0);
  if (candidates.length === 0) return 0;
  const cheapest = Math.min(...candidates);
  return Math.max(
    0,
    Math.min(cheapest * (1 - MAX_PERCENT_DISCOUNT), cheapest - couponDiscountFor(couponApplied, cheapest, settings))
  );
}

/** A registration may be confirmed for ₹0 only if the event genuinely allows it. */
async function isFreeRegistrationAllowed(eventId: any, passName: any, couponApplied?: any): Promise<boolean> {
  const settings = await getEventPaymentSettings(eventId);
  if (!settings) return true; // no pricing configured for this event → it is a free event
  const flag = settings.free_registration_allowed;
  if (flag === 1 || flag === "1" || flag === true) return true;
  const plans = parsePricingPlans(settings.pricing_plans);
  if (plans.length === 0) return true;
  // Same fallback as the registration modal: unknown pass → featured / first plan
  const plan = findPlan(plans, passName) || plans.find((p) => p?.is_featured) || plans[0];
  const base = lowestPlanBase(plan);
  if (base <= 0) return true;
  return base - couponDiscountFor(couponApplied, base, settings) <= 0;
}

/**
 * Confirms with Razorpay that a payment is real and captured/authorized, belongs to the given
 * order, and has not already been used for another registration. Returns the actual amount paid (INR).
 */
/** Colours of the active Register Promotion Bar template for an event (event-specific first, then global). */
async function getActivePromotionStyle(eventId: any): Promise<{ primary: string; secondary: string }> {
  const fallback = { primary: "#5B21B6", secondary: "#1E1B4B" };
  if (!pool) return fallback;
  const safeColor = (c: any, d: string) => (typeof c === "string" && /^#[0-9a-fA-F]{3,8}$/.test(c.trim()) ? c.trim() : d);
  try {
    const ev = String(eventId || "");
    const [rows]: any = await pool.query(
      "SELECT primary_color, secondary_color FROM promotion_templates WHERE is_active = 1 ORDER BY (event_id = ? OR event_slug = ?) DESC, (event_id = 'all' OR event_slug = 'all') DESC, created_at DESC LIMIT 1",
      [ev, ev]
    );
    if (rows && rows.length > 0) {
      return { primary: safeColor(rows[0].primary_color, fallback.primary), secondary: safeColor(rows[0].secondary_color, fallback.secondary) };
    }
  } catch {
    /* colours are cosmetic */
  }
  return fallback;
}

/** Registration id a Razorpay payment was made for: from the checkout notes, else from its order's notes. */
async function getPaymentRegistrationRef(payment: any): Promise<string> {
  const fromPayment = payment?.notes?.registration_id;
  if (fromPayment) return String(fromPayment);
  if (payment?.order_id && razorpayClient) {
    try {
      const order: any = await razorpayClient.orders.fetch(payment.order_id);
      if (order?.notes?.registration_id) return String(order.notes.registration_id);
    } catch {
      /* order lookup is best-effort */
    }
  }
  return "";
}

/**
 * Marks a registration as paid after the payment was confirmed with Razorpay itself
 * (used by the admin "Re-verify payment" tool and the Razorpay webhook), then e-mails the pass.
 * Never lowers a registration that is already confirmed.
 */
async function confirmRegistrationFromRazorpay(
  registrationId: string,
  paymentId: string,
  orderId: string | null,
  amountPaid: number,
  source: string
): Promise<{ ok: boolean; status: string; message: string; emailSent?: boolean; registration?: any }> {
  if (!pool) return { ok: false, status: "error", message: "Database is not connected." };
  const existing = await getRegistrationById(registrationId);
  if (!existing) return { ok: false, status: "not_found", message: "Registration not found." };
  if (isPaidOrConfirmed(existing)) {
    return { ok: true, status: "already_confirmed", message: "This registration is already confirmed.", registration: existing };
  }

  const minimum = await getMinimumLegitAmount(existing.event_id, existing.pass_name, existing.coupon_applied);
  if (minimum !== null && amountPaid + 1 < minimum) {
    await pool.query(
      "UPDATE registrations SET payment_status = 'Paid (Amount Mismatch - Review)', status = 'Pending', payment_id = ?, razorpay_order_id = COALESCE(?, razorpay_order_id), payment_amount = ? WHERE id = ?",
      [paymentId, orderId, amountPaid, registrationId]
    );
    console.warn(`[Razorpay:${source}] Underpayment on ${registrationId}: paid ₹${amountPaid}, minimum ₹${minimum}`);
    return {
      ok: false,
      status: "amount_mismatch",
      message: `Paid ₹${amountPaid} is less than the pass price (minimum ₹${minimum}). Marked "Amount Mismatch - Review".`,
    };
  }

  await pool.query(
    "UPDATE registrations SET payment_status = 'Paid', status = 'Confirmed', payment_id = ?, razorpay_order_id = COALESCE(?, razorpay_order_id), payment_amount = CASE WHEN ? > 0 THEN ? ELSE payment_amount END WHERE id = ?",
    [paymentId, orderId, amountPaid, amountPaid, registrationId]
  );
  const reg: any = await getRegistrationById(registrationId);
  let emailSent = false;
  if (reg) {
    try {
      emailSent = await sendRegistrationConfirmationEmail({
        registrationId: reg.id,
        firstName: reg.first_name || (reg.name ? reg.name.split(" ")[0] : "Delegate"),
        lastName: reg.last_name || "",
        fullName: reg.name,
        email: reg.email,
        phone: reg.phone,
        organization: reg.organization,
        designation: reg.designation,
        city: reg.city,
        country: reg.country || "India",
        registrationCategory: reg.pass_name || reg.registration_category || "Executive Delegate",
        registeringCity: reg.registering_city || reg.city || "Hyderabad",
        referralSource: reg.referral_source || "Online Checkout",
        eventId: reg.event_id,
        eventTitle: reg.event_title,
        paymentStatus: "Paid",
        paymentId,
        razorpayOrderId: orderId || reg.razorpay_order_id || "",
        paymentAmount: Number(reg.payment_amount) || amountPaid,
        passPrice: Number(reg.pass_price) || 0,
        gstAmount: Number(reg.gst_amount) || 0,
        discountAmount: Number(reg.discount_amount) || 0,
        awardNomination: reg.award_nomination || "No",
        awardCategory: reg.award_category || "",
        awardTeamCategory: reg.award_team_category || "",
        awardNominationFee: Number(reg.award_nomination_fee) || 0,
        teamAwardNomination: reg.team_award_nomination || "No",
        teamAwardCategory: reg.team_award_category || "",
        teamAwardFee: Number(reg.team_award_fee) || 0,
        orgAwardNomination: reg.org_award_nomination || "No",
        orgAwardCategory: reg.org_award_category || "",
        orgAwardFee: Number(reg.org_award_fee) || 0,
        couponApplied: reg.coupon_applied,
        createdAt: reg.created_at,
      } as any);
    } catch (mailErr: any) {
      console.error(`[Razorpay:${source}] Confirmation e-mail failed for ${registrationId}:`, mailErr?.message || mailErr);
    }
    if (io) {
      io.to(ADMIN_ROOM).emit("new_registration", {
        registration: toPublicRegistration(reg),
        message: `🎉 Payment Confirmed (${source})! ${reg.name} registered for ${reg.event_title}.`,
      });
      io.emit("event_payment_updated", { eventId: reg.event_id, registrationId: reg.id, paymentStatus: "Paid" });
    }
  }
  console.log(`[Razorpay:${source}] Registration ${registrationId} confirmed with payment ${paymentId} (₹${amountPaid})`);
  return { ok: true, status: "confirmed", message: "Payment verified with Razorpay. Registration confirmed.", emailSent, registration: reg };
}

async function verifyRazorpayPaymentServerSide(
  paymentId: any,
  orderId: any,
  registrationId: any
): Promise<{ ok: boolean; amount: number; reason?: string; orderId?: string }> {
  if (!razorpayClient) return { ok: false, amount: 0, reason: "Payment gateway is not configured." };
  if (typeof paymentId !== "string" || !paymentId.startsWith("pay_")) {
    return { ok: false, amount: 0, reason: "Invalid payment reference." };
  }
  let payment: any;
  try {
    payment = await razorpayClient.payments.fetch(paymentId);
  } catch (e: any) {
    return { ok: false, amount: 0, reason: "Could not confirm payment with Razorpay." };
  }
  if (!payment || (payment.status !== "captured" && payment.status !== "authorized")) {
    return { ok: false, amount: 0, reason: "Payment is not completed." };
  }
  if (orderId && payment.order_id && String(payment.order_id) !== String(orderId)) {
    return { ok: false, amount: 0, reason: "Payment does not belong to this order." };
  }
  // The payment must be for THIS registration (checkout notes or the order's notes carry its id)
  const paymentRegRef = await getPaymentRegistrationRef(payment);
  if (paymentRegRef && registrationId && paymentRegRef !== String(registrationId)) {
    return { ok: false, amount: 0, reason: "Payment does not belong to this registration." };
  }
  // An "authorized" payment is refunded by Razorpay after a few days unless it is captured
  if (payment.status === "authorized") {
    try {
      payment = await razorpayClient.payments.capture(paymentId, payment.amount, payment.currency || "INR");
      console.log(`[Razorpay] Captured authorized payment ${paymentId}`);
    } catch (capErr: any) {
      console.warn(`[Razorpay] Could not capture ${paymentId}:`, capErr?.error?.description || capErr?.message || capErr);
    }
  }
  if (pool) {
    const [used]: any = await pool.query(
      "SELECT id FROM registrations WHERE payment_id = ? AND id <> ? LIMIT 1",
      [paymentId, String(registrationId || "")]
    );
    if (used && used.length > 0) {
      return { ok: false, amount: 0, reason: "This payment has already been used for another registration." };
    }
  }
  return { ok: true, amount: (Number(payment.amount) || 0) / 100, orderId: payment.order_id };
}

// Input Sanitization Helper
function sanitizeText(input: any): string {
  if (typeof input !== "string") return input;
  return input.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "").trim();
}

// Save Base64 Image permanently to MySQL uploaded_media table and mirror to disk
async function saveBase64MediaToDb(dataStr: string, originalFilename?: string): Promise<{ id: string; url: string; mime_type: string }> {
  if (!dataStr || typeof dataStr !== "string" || !dataStr.startsWith("data:image/")) {
    return { id: "", url: dataStr, mime_type: "image/png" };
  }

  try {
    const match = dataStr.match(/^data:(image\/[a-zA-Z0-9\+\-]+);base64,(.+)$/s);
    const mimeType = match ? match[1] : "image/png";
    const ext = mimeType.split("/")[1]?.replace(/\+xml/, "") || "png";
    const base64Data = match ? match[2] : dataStr.replace(/^data:image\/[a-zA-Z0-9]+;base64,/, "");

    const id = `med_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
    const uniqueFilename = `${id}.${ext}`;
    // Only a single safe path segment may ever be written to disk (blocks ../ traversal)
    const cleanFilename = (originalFilename && safeFileName(sanitizeText(originalFilename))) || uniqueFilename;
    const buffer = Buffer.from(base64Data, "base64");

    // 1. Permanently store into MySQL database
    if (pool) {
      try {
        await ensureMediaUploadsTable();
        await pool.query(
          `INSERT INTO uploaded_media (id, filename, mime_type, data_base64, size_bytes)
           VALUES (?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE data_base64 = VALUES(data_base64), size_bytes = VALUES(size_bytes)`,
          [id, cleanFilename, mimeType, dataStr, buffer.length]
        );
      } catch (dbErr) {
        console.error("[MySQL] Media upload database insert error:", dbErr);
      }
    }

    // 2. Also write to disk mirror directories
    try {
      const dir1 = path.join(__dirname, "../public/uploads");
      const dir2 = path.resolve(process.cwd(), "public", "uploads");
      const dir3 = path.resolve(process.cwd(), "uploads");

      [dir1, dir2, dir3].forEach((d) => {
        if (!fs.existsSync(d)) {
          try { fs.mkdirSync(d, { recursive: true }); } catch (e) {}
        }
      });

      [dir1, dir2, dir3].forEach((d) => {
        try {
          fs.writeFileSync(path.join(d, uniqueFilename), buffer);
          if (cleanFilename !== uniqueFilename) {
            fs.writeFileSync(path.join(d, cleanFilename), buffer);
          }
        } catch (e) {}
      });
    } catch (diskErr) {}

    return {
      id,
      url: `/api/media/${id}`,
      mime_type: mimeType,
    };
  } catch (err) {
    console.error("Error in saveBase64MediaToDb:", err);
    return { id: "", url: dataStr, mime_type: "image/png" };
  }
}

// Synchronous wrapper that initiates database storage and returns permanent /api/media URL
function saveBase64Image(dataStr: string): string {
  if (!dataStr || typeof dataStr !== "string" || !dataStr.startsWith("data:image/")) {
    return dataStr;
  }
  try {
    const match = dataStr.match(/^data:(image\/[a-zA-Z0-9\+\-]+);base64,(.+)$/s);
    const mimeType = match ? match[1] : "image/png";
    const ext = mimeType.split("/")[1]?.replace(/\+xml/, "") || "png";
    const base64Data = match ? match[2] : dataStr.replace(/^data:image\/[a-zA-Z0-9]+;base64,/, "");

    const id = `med_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
    const uniqueFilename = `${id}.${ext}`;
    const buffer = Buffer.from(base64Data, "base64");

    // Async persist to MySQL database
    if (pool) {
      ensureMediaUploadsTable()
        .then(() => {
          return pool.query(
            `INSERT INTO uploaded_media (id, filename, mime_type, data_base64, size_bytes)
             VALUES (?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE data_base64 = VALUES(data_base64), size_bytes = VALUES(size_bytes)`,
            [id, uniqueFilename, mimeType, dataStr, buffer.length]
          );
        })
        .catch((e) => console.error("[MySQL] Error async saving media:", e));
    }

    // Disk write mirror
    const dir1 = path.join(__dirname, "../public/uploads");
    const dir2 = path.resolve(process.cwd(), "public", "uploads");
    const dir3 = path.resolve(process.cwd(), "uploads");

    [dir1, dir2, dir3].forEach((d) => {
      if (!fs.existsSync(d)) {
        try { fs.mkdirSync(d, { recursive: true }); } catch (e) {}
      }
    });

    [dir1, dir2, dir3].forEach((d) => {
      try {
        fs.writeFileSync(path.join(d, uniqueFilename), buffer);
      } catch (e) {}
    });

    return `/api/media/${id}`;
  } catch (err) {
    console.error("Error saving base64 image:", err);
    return dataStr;
  }
}

// Automatically scans event fields (speakers, zura, sponsors, gallery, banners)
// and ensures any base64 images are stored in MySQL uploaded_media and replaced with /api/media/ URLs
async function processEventMediaFields(eventData: any): Promise<void> {
  if (!eventData) return;

  if (eventData.image && typeof eventData.image === "string" && eventData.image.startsWith("data:image/")) {
    const res = await saveBase64MediaToDb(eventData.image, "event_banner");
    eventData.image = res.url;
  }
  if (eventData.about_image && typeof eventData.about_image === "string" && eventData.about_image.startsWith("data:image/")) {
    const res = await saveBase64MediaToDb(eventData.about_image, "about_image");
    eventData.about_image = res.url;
  }

  // Speakers
  if (eventData.speakers_list) {
    try {
      const list = typeof eventData.speakers_list === "string" ? JSON.parse(eventData.speakers_list) : eventData.speakers_list;
      if (Array.isArray(list)) {
        let modified = false;
        for (const spk of list) {
          if (spk && spk.photo && typeof spk.photo === "string" && spk.photo.startsWith("data:image/")) {
            const res = await saveBase64MediaToDb(spk.photo, `${spk.name || "speaker"}_photo`);
            spk.photo = res.url;
            modified = true;
          }
        }
        if (modified) {
          eventData.speakers_list = typeof eventData.speakers_list === "string" ? JSON.stringify(list) : list;
        }
      }
    } catch (e) {}
  }

  // Zura & Jury Board
  if (eventData.zura_list) {
    try {
      const list = typeof eventData.zura_list === "string" ? JSON.parse(eventData.zura_list) : eventData.zura_list;
      if (Array.isArray(list)) {
        let modified = false;
        for (const z of list) {
          if (z && z.photo && typeof z.photo === "string" && z.photo.startsWith("data:image/")) {
            const res = await saveBase64MediaToDb(z.photo, `${z.name || "zura"}_photo`);
            z.photo = res.url;
            modified = true;
          }
        }
        if (modified) {
          eventData.zura_list = typeof eventData.zura_list === "string" ? JSON.stringify(list) : list;
        }
      }
    } catch (e) {}
  }

  // Sponsors
  if (eventData.sponsors_list) {
    try {
      const list = typeof eventData.sponsors_list === "string" ? JSON.parse(eventData.sponsors_list) : eventData.sponsors_list;
      if (Array.isArray(list)) {
        let modified = false;
        for (const sp of list) {
          if (sp && sp.logo && typeof sp.logo === "string" && sp.logo.startsWith("data:image/")) {
            const res = await saveBase64MediaToDb(sp.logo, `${sp.name || "sponsor"}_logo`);
            sp.logo = res.url;
            modified = true;
          }
        }
        if (modified) {
          eventData.sponsors_list = typeof eventData.sponsors_list === "string" ? JSON.stringify(list) : list;
        }
      }
    } catch (e) {}
  }

  // Gallery
  if (eventData.gallery_list) {
    try {
      const list = typeof eventData.gallery_list === "string" ? JSON.parse(eventData.gallery_list) : eventData.gallery_list;
      if (Array.isArray(list)) {
        let modified = false;
        for (const g of list) {
          if (g && g.url && typeof g.url === "string" && g.url.startsWith("data:image/")) {
            const res = await saveBase64MediaToDb(g.url, "gallery_photo");
            g.url = res.url;
            modified = true;
          }
        }
        if (modified) {
          eventData.gallery_list = typeof eventData.gallery_list === "string" ? JSON.stringify(list) : list;
        }
      }
    } catch (e) {}
  }
}

// Serve static assets from public folder (including compiled frontend build)
const publicPath = path.join(__dirname, "../public");
const uploadsPath = path.join(publicPath, "uploads");
const assetsPath = path.join(publicPath, "assets");

// Permanent Database Media Serving Endpoint
app.get("/api/media/:id", async (req, res) => {
  const id = safeFileName(req.params.id);
  if (!id) {
    return res.status(404).json({ success: false, message: "Media not found." });
  }
  setUploadSecurityHeaders(res, id);
  try {
    if (pool) {
      await ensureMediaUploadsTable();
      const [rows]: any = await pool.query(
        "SELECT mime_type, data_base64 FROM uploaded_media WHERE id = ? OR filename = ? LIMIT 1",
        [id, id]
      );
      if (rows && rows.length > 0) {
        const item = rows[0];
        let base64Data = item.data_base64;
        if (base64Data.startsWith("data:")) {
          base64Data = base64Data.replace(/^data:[^;]+;base64,/, "");
        }
        const imgBuffer = Buffer.from(base64Data, "base64");
        res.setHeader("Content-Type", item.mime_type || "image/png");
        setUploadSecurityHeaders(res, item.mime_type);
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        res.setHeader("ETag", `"${id}"`);
        return res.send(imgBuffer);
      }
    }

    // Disk fallback
    const possiblePaths = [
      path.join(__dirname, "../public/uploads", id),
      path.resolve(process.cwd(), "public", "uploads", id),
      path.resolve(process.cwd(), "uploads", id),
    ];
    for (const p of possiblePaths) {
      if (fs.existsSync(p)) {
        return res.sendFile(p);
      }
    }

    return res.status(404).json({ success: false, message: "Media not found." });
  } catch (err) {
    console.error("Serve media error:", err);
    return res.status(500).json({ success: false, message: "Error serving media." });
  }
});

// Robust Uploads Handler with Database Lookup
// Uploaded files are user/admin supplied: serve them inert (no scripts, even inside SVG)
// Only script-capable formats (SVG / HTML / XML) get the strict sandbox, so PDFs and images keep working.
const SCRIPTABLE_UPLOAD_RE = /(svg|html?|xml|xhtml)/i;
function setUploadSecurityHeaders(res: any, hint?: string) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (hint && SCRIPTABLE_UPLOAD_RE.test(hint)) {
    res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
  }
}

const serveUploadsHandler = async (req: any, res: any, next: any) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  const rawName = req.params.filename || req.params[0];
  if (!rawName) return next();
  // Block path traversal such as ..%2F..%2F.env
  const filename = safeFileName(rawName);
  if (!filename) return res.status(404).send("File not found");
  setUploadSecurityHeaders(res, filename);

  // 1. Try disk
  const possiblePaths = [
    path.join(__dirname, "../public/uploads", filename),
    path.resolve(process.cwd(), "public", "uploads", filename),
    path.resolve(process.cwd(), "uploads", filename),
  ];
  for (const p of possiblePaths) {
    if (fs.existsSync(p)) {
      return res.sendFile(p);
    }
  }

  // 2. Try Database uploaded_media
  try {
    if (pool) {
      await ensureMediaUploadsTable();
      const cleanId = filename.replace(/\.[a-zA-Z0-9]+$/, "");
      const [rows]: any = await pool.query(
        "SELECT mime_type, data_base64 FROM uploaded_media WHERE filename = ? OR id = ? OR id = ? LIMIT 1",
        [filename, filename, cleanId]
      );
      if (rows && rows.length > 0) {
        const item = rows[0];
        let base64Data = item.data_base64;
        if (base64Data.startsWith("data:")) {
          base64Data = base64Data.replace(/^data:[^;]+;base64,/, "");
        }
        const imgBuffer = Buffer.from(base64Data, "base64");
        res.setHeader("Content-Type", item.mime_type || "image/png");
        setUploadSecurityHeaders(res, item.mime_type);
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        return res.send(imgBuffer);
      }
    }
  } catch (e) {}

  return res.status(404).send("File not found");
};

app.get("/api/uploads/:filename", serveUploadsHandler);
app.get("/uploads/:filename", serveUploadsHandler);

app.use("/uploads", (req, res, next) => { setUploadSecurityHeaders(res, req.path); next(); });
app.use("/uploads", express.static(uploadsPath));
app.use("/uploads", express.static(path.resolve(process.cwd(), "public", "uploads")));
app.use("/uploads", express.static(path.resolve(process.cwd(), "uploads")));

app.use("/assets", express.static(assetsPath));
app.use("/assets", express.static(path.resolve(process.cwd(), "public", "assets")));

app.use(express.static(publicPath));

// Candidate paths for frontend build
const candidatePaths = [
  publicPath,
  path.resolve(process.cwd(), "backend", "public"),
  path.resolve(process.cwd(), "frontend", "dist"),
  path.resolve(__dirname, "../../frontend/dist"),
  path.resolve(__dirname, "../frontend/dist"),
];

let activeFrontendDist: string | null = null;
for (const candidate of candidatePaths) {
  if (fs.existsSync(candidate) && fs.existsSync(path.join(candidate, "index.html"))) {
    activeFrontendDist = candidate;
    break;
  }
}

if (activeFrontendDist) {
  console.log(`[Static] Serving frontend build from: ${activeFrontendDist}`);
  app.use(express.static(activeFrontendDist));
}

app.get([
  "/favicon.ico",
  "/favicon.png",
  "/favicon-16x16.png",
  "/favicon-32x32.png",
  "/favicon-48x48.png",
  "/favicon-96x96.png",
  "/favicon-144x144.png",
  "/favicon-192x192.png",
  "/favicon-512x512.png",
  "/apple-touch-icon.png",
  "/logo.jpeg",
  "/site.webmanifest"
], (req, res) => {
  const filename = req.path.replace(/^\//, "");
  const targetPath = path.join(publicPath, filename);
  if (fs.existsSync(targetPath)) {
    res.setHeader("Cache-Control", "public, max-age=604800, immutable");
    return res.sendFile(targetPath);
  }
  return res.sendFile(path.join(publicPath, "favicon.ico"));
});

const io = new Server(server, {
  cors: {
    origin: (origin, callback) => callback(null, isOriginAllowed(origin)),
    methods: ["GET", "POST"],
  },
  allowRequest: (req, callback) => callback(null, isOriginAllowed(req.headers.origin, req.headers.host)),
});

// Sockets that proved admin identity join this room; personal data is only emitted here.
const ADMIN_ROOM = "admins";

// --- Admin session helpers (token revocation + live account check) ---
const revokedTokens = new Map<string, number>(); // sha256(token) -> expiry (ms)
function tokenFingerprint(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}
function revokeToken(token: string) {
  const decoded: any = jwt.decode(token);
  const exp = decoded?.exp ? decoded.exp * 1000 : Date.now() + 12 * 60 * 60 * 1000;
  revokedTokens.set(tokenFingerprint(token), exp);
}
setInterval(() => {
  const now = Date.now();
  for (const [k, exp] of revokedTokens) if (exp < now) revokedTokens.delete(k);
}, 30 * 60 * 1000).unref();

const adminAccountCache = new Map<string, { at: number; admin: any | null }>();
async function loadAdminAccount(id: any): Promise<any | null | undefined> {
  if (!pool || id === undefined || id === null) return undefined; // unknown (DB unavailable)
  const key = String(id);
  const cached = adminAccountCache.get(key);
  if (cached && Date.now() - cached.at < 60 * 1000) return cached.admin;
  try {
    const [rows]: any = await pool.query("SELECT id, name, email, role FROM admins WHERE id = ? LIMIT 1", [id]);
    const admin = rows && rows.length > 0 ? rows[0] : null;
    adminAccountCache.set(key, { at: Date.now(), admin });
    return admin;
  } catch {
    return undefined;
  }
}
function invalidateAdminAccountCache() {
  adminAccountCache.clear();
}

/** Verifies a JWT, rejects revoked tokens and deleted accounts, and refreshes the role from the DB. */
async function verifyAdminToken(token: string): Promise<any | null> {
  if (!token || revokedTokens.has(tokenFingerprint(token))) return null;
  let decoded: any;
  try {
    decoded = jwt.verify(token, JWT_SECRET);
  } catch {
    return null;
  }
  const account = await loadAdminAccount(decoded.id);
  if (account === null) return null; // account was deleted
  if (account) decoded = { ...decoded, role: account.role, email: account.email, name: account.name };
  return decoded;
}

const SCANNER_ROLES = new Set(["scanner", "subadmin", "gate_staff"]);
const FULL_ADMIN_ROLES = ["admin", "super_admin"];

/** Admin API paths a gate scanner account may call (everything else is refused). */
function isScannerAllowedPath(method: string, p: string): boolean {
  if (p === "/api/admin/me" && method === "GET") return true;
  if ((p === "/api/admin/logout" || p === "/api/admin/refresh") && method === "POST") return true;
  if (p === "/api/admin/checkin/stats" || p === "/api/admin/checkin/search") return method === "GET";
  if (p === "/api/admin/checkin/scan" || p === "/api/admin/checkin/record-print" || p === "/api/admin/checkin/undo") {
    return method === "POST";
  }
  return false;
}

let liveActiveUsers = 0;

// Socket.IO real-time event handlers
io.on("connection", (socket) => {
  liveActiveUsers++;
  console.log(`[Socket.IO] Client connected: ${socket.id} (Active Users: ${liveActiveUsers})`);

  io.emit("live_users_update", { activeUsers: liveActiveUsers });

  socket.on("disconnect", () => {
    liveActiveUsers = Math.max(0, liveActiveUsers - 1);
    console.log(`[Socket.IO] Client disconnected: ${socket.id} (Active Users: ${liveActiveUsers})`);
    io.emit("live_users_update", { activeUsers: liveActiveUsers });
  });

  // Admin dashboard proves identity with its JWT to receive personal-data events
  const joinAdminRoom = async (token: any) => {
    if (typeof token !== "string" || !token) return;
    const admin = await verifyAdminToken(token);
    // Gate scanner accounts never receive personal-data broadcasts
    if (admin && !SCANNER_ROLES.has(String(admin.role))) socket.join(ADMIN_ROOM);
  };
  joinAdminRoom((socket.handshake.auth as any)?.token);
  socket.on("admin_auth", (token: any) => {
    joinAdminRoom(token);
  });

  socket.on("get_initial_data", async () => {
    if (!socket.rooms.has(ADMIN_ROOM)) return; // registrations are private
    try {
      let totalRegistrations = 0;
      let recentRegistrations: any[] = [];

      if (pool) {
        const [regCount]: any = await pool.query("SELECT COUNT(*) as count FROM registrations");
        totalRegistrations = regCount[0]?.count || 0;

        const [recent]: any = await pool.query("SELECT * FROM registrations ORDER BY created_at DESC LIMIT 5");
        recentRegistrations = recent;
      }

      socket.emit("initial_data", {
        activeUsers: liveActiveUsers,
        totalRegistrations,
        recentRegistrations,
      });
    } catch (err) {
      console.error("[Socket.IO] Error fetching initial data:", err);
    }
  });
});

// Middleware: Authenticate Admin Token
const authenticateAdmin = async (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ success: false, message: "Unauthorized access. No token provided." });
  }

  const token = authHeader.split(" ")[1] || "";
  const decoded = await verifyAdminToken(token);
  if (!decoded) {
    return res.status(401).json({ success: false, message: "Invalid or expired session token." });
  }
  (req as any).admin = decoded;
  (req as any).adminToken = token;

  // Gate scanner staff (scanner / subadmin / gate_staff): QR scanner functions ONLY.
  // Allowed: check-in scan / search / stats / undo / badge print, and their own session.
  // Everything else (reading registrations, contacts, payments, exports, any edit or delete) is refused.
  if (SCANNER_ROLES.has(String(decoded.role))) {
    if (!isScannerAllowedPath(req.method, req.path)) {
      return res.status(403).json({ success: false, message: "Forbidden: Gate scanner accounts can only use the QR scanner." });
    }
  }
  next();
};

// Middleware: Require Specific Admin Role
const requireRole = (allowedRoles: string[]) => {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const admin = (req as any).admin;
    if (!admin || !allowedRoles.includes(admin.role)) {
      return res.status(403).json({ success: false, message: "Forbidden: Insufficient administrative privileges." });
    }
    next();
  };
};


// --- PUBLIC REST API ENDPOINTS ---

// --- POPUP ADVERTISEMENT API ENDPOINTS ---

// GET /api/popup/active - Fetch active popup settings and configured active events for site visitors (Cached)
app.get("/api/popup/active", async (_req, res) => {
  const cacheKey = "popup_active";
  const cached = getFastCache(cacheKey);
  if (cached) {
    return res.json(cached);
  }

  try {
    if (!pool) {
      return res.json({ success: true, settings: null, events: [] });
    }
    const [settingsRows]: any = await pool.query("SELECT * FROM popup_settings WHERE id = 1 LIMIT 1");
    const settings = settingsRows.length > 0 ? settingsRows[0] : null;

    const [eventRows]: any = await pool.query(`
      SELECT pe.id as popup_event_id, pe.priority, pe.active, e.*
      FROM popup_events pe
      JOIN events e ON pe.event_id = e.id
      WHERE pe.active = 1 AND e.status != 'draft' AND e.status != 'archived'
      ORDER BY pe.priority ASC, e.created_at DESC
    `);

    const result = {
      success: true,
      settings,
      events: eventRows,
    };
    setFastCache(cacheKey, result, 45);
    res.json(result);
  } catch (err: any) {
    console.error("[API] Error fetching active popup data:", err);
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET /api/popup/settings - Fetch popup settings
app.get("/api/popup/settings", async (_req, res) => {
  try {
    if (!pool) {
      return res.json({ success: true, settings: {} });
    }
    const [rows]: any = await pool.query("SELECT * FROM popup_settings WHERE id = 1 LIMIT 1");
    res.json({ success: true, settings: rows[0] || {} });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// PUT /api/popup/settings - Update popup settings (Admin)
app.put("/api/popup/settings", authenticateAdmin, async (req, res) => {
  try {
    if (!pool) return res.status(500).json({ success: false, message: "Database not connected" });
    const s = req.body;
    await pool.query(`
      UPDATE popup_settings SET
        popup_title = ?, popup_subtitle = ?, theme_color = ?, button_color = ?,
        background_color = ?, border_color = ?, overlay_opacity = ?, border_radius = ?,
        animation_type = ?, position = ?, show_on_load = ?, show_after_delay = ?,
        delay_seconds = ?, show_on_scroll = ?, scroll_percentage = ?, once_per_session = ?,
        cookie_duration_days = ?, status = ?, popup_logo = ?, popup_banner = ?,
        show_close_button = ?, enable_maybe_later = ?, popup_width = ?, blur_background = ?,
        trigger_mode = ?, priority = ?, start_date = ?, end_date = ?,
        daily_start_time = ?, daily_end_time = ?
      WHERE id = 1
    `, [
      s.popup_title || 'Nominations are Open',
      s.popup_subtitle || '',
      s.theme_color || '#D4AF37',
      s.button_color || '#D4AF37',
      s.background_color || '#0B0F19',
      s.border_color || 'rgba(212,175,55,0.3)',
      s.overlay_opacity ?? 80,
      s.border_radius ?? 28,
      s.animation_type || 'scale_fade',
      s.position || 'center',
      s.show_on_load ? 1 : 0,
      s.show_after_delay ? 1 : 0,
      s.delay_seconds ?? 5,
      s.show_on_scroll ? 1 : 0,
      s.scroll_percentage ?? 40,
      s.once_per_session ? 1 : 0,
      s.cookie_duration_days ?? 1,
      s.status || 'active',
      s.popup_logo || '',
      s.popup_banner || '',
      s.show_close_button !== undefined ? (s.show_close_button ? 1 : 0) : 1,
      s.enable_maybe_later !== undefined ? (s.enable_maybe_later ? 1 : 0) : 1,
      s.popup_width || 'max-w-2xl',
      s.blur_background !== undefined ? (s.blur_background ? 1 : 0) : 1,
      s.trigger_mode || 'all',
      s.priority || 'high',
      s.start_date || '',
      s.end_date || '',
      s.daily_start_time || '',
      s.daily_end_time || ''
    ]);

    const [updatedRows]: any = await pool.query("SELECT * FROM popup_settings WHERE id = 1 LIMIT 1");
    const updatedSettings = updatedRows[0];
    invalidateFastCache("popup_");
    io.emit("popup_settings_updated", updatedSettings);

    res.json({ success: true, message: "Popup settings updated successfully", settings: updatedSettings });
  } catch (err: any) {
    console.error("[API] Error updating popup settings:", err);
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET /api/popup/events - List all popup events with full event details
app.get("/api/popup/events", async (_req, res) => {
  try {
    if (!pool) return res.json({ success: true, events: [] });
    const [rows]: any = await pool.query(`
      SELECT pe.id as popup_event_id, pe.event_id, pe.priority, pe.active, e.*
      FROM popup_events pe
      JOIN events e ON pe.event_id = e.id
      ORDER BY pe.priority ASC
    `);
    res.json({ success: true, events: rows });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// POST /api/popup/events - Batch save / update selected active popup events (Admin)
app.post("/api/popup/events", authenticateAdmin, async (req, res) => {
  try {
    if (!pool) return res.status(500).json({ success: false, message: "Database not connected" });
    const { selected_event_ids } = req.body; // Array of event_id strings
    if (!Array.isArray(selected_event_ids)) {
      return res.status(400).json({ success: false, message: "selected_event_ids must be an array of event IDs" });
    }

    // Clear existing popup_events mapping and insert new ones
    await pool.query("DELETE FROM popup_events");
    let priority = 1;
    for (const eid of selected_event_ids) {
      await pool.query(
        "INSERT INTO popup_events (event_id, priority, active) VALUES (?, ?, 1)",
        [eid, priority++]
      );
    }

    const [rows]: any = await pool.query(`
      SELECT pe.id as popup_event_id, pe.event_id, pe.priority, pe.active, e.*
      FROM popup_events pe
      JOIN events e ON pe.event_id = e.id
      ORDER BY pe.priority ASC
    `);

    io.emit("popup_events_updated", rows);
    res.json({ success: true, message: "Popup active events updated successfully", events: rows });
  } catch (err: any) {
    console.error("[API] Error updating popup events:", err);
    res.status(500).json({ success: false, message: err.message });
  }
});

// DELETE /api/popup/events/:id - Delete / remove single popup event mapping
app.delete("/api/popup/events/:id", authenticateAdmin, async (req, res) => {
  try {
    if (!pool) return res.status(500).json({ success: false, message: "Database not connected" });
    const { id } = req.params;
    await pool.query("DELETE FROM popup_events WHERE id = ? OR event_id = ?", [id, id]);
    res.json({ success: true, message: "Popup event removed" });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Analytics Tracking Endpoints
app.post("/api/popup/view", async (req, res) => {
  try {
    if (!pool) return res.json({ success: true });
    const { event_id, session_id } = req.body;
    const ip = req.ip || req.headers["x-forwarded-for"] || "127.0.0.1";
    await pool.query(
      "INSERT INTO popup_analytics (event_id, action_type, session_id, ip_address) VALUES (?, 'view', ?, ?)",
      [event_id || "ALL", session_id || "ANON", Array.isArray(ip) ? ip[0] : ip]
    );
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.post("/api/popup/click", async (req, res) => {
  try {
    if (!pool) return res.json({ success: true });
    const { event_id, session_id } = req.body;
    const ip = req.ip || req.headers["x-forwarded-for"] || "127.0.0.1";
    await pool.query(
      "INSERT INTO popup_analytics (event_id, action_type, session_id, ip_address) VALUES (?, 'click', ?, ?)",
      [event_id || "ALL", session_id || "ANON", Array.isArray(ip) ? ip[0] : ip]
    );
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.post("/api/popup/close", async (req, res) => {
  try {
    if (!pool) return res.json({ success: true });
    const { event_id, session_id } = req.body;
    const ip = req.ip || req.headers["x-forwarded-for"] || "127.0.0.1";
    await pool.query(
      "INSERT INTO popup_analytics (event_id, action_type, session_id, ip_address) VALUES (?, 'close', ?, ?)",
      [event_id || "ALL", session_id || "ANON", Array.isArray(ip) ? ip[0] : ip]
    );
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET /api/popup/analytics - Fetch overall analytics metrics for Admin Dashboard
app.get("/api/popup/analytics", authenticateAdmin, async (_req, res) => {
  try {
    if (!pool) return res.json({ success: true, summary: {}, eventsBreakdown: [] });

    const [viewCount]: any = await pool.query("SELECT COUNT(*) as count FROM popup_analytics WHERE action_type = 'view'");
    const [clickCount]: any = await pool.query("SELECT COUNT(*) as count FROM popup_analytics WHERE action_type = 'click'");
    const [closeCount]: any = await pool.query("SELECT COUNT(*) as count FROM popup_analytics WHERE action_type = 'close'");

    const views = viewCount[0]?.count || 0;
    const clicks = clickCount[0]?.count || 0;
    const closes = closeCount[0]?.count || 0;
    const ctr = views > 0 ? ((clicks / views) * 100).toFixed(2) : "0.00";

    const [breakdown]: any = await pool.query(`
      SELECT 
        pa.event_id,
        COALESCE(e.title, pa.event_id) as event_title,
        SUM(CASE WHEN pa.action_type = 'view' THEN 1 ELSE 0 END) as views,
        SUM(CASE WHEN pa.action_type = 'click' THEN 1 ELSE 0 END) as clicks,
        SUM(CASE WHEN pa.action_type = 'close' THEN 1 ELSE 0 END) as closes
      FROM popup_analytics pa
      LEFT JOIN events e ON pa.event_id = e.id
      GROUP BY pa.event_id, e.title
    `);

    res.json({
      success: true,
      summary: {
        total_views: views,
        total_clicks: clicks,
        total_closes: closes,
        ctr: `${ctr}%`,
      },
      eventsBreakdown: breakdown.map((item: any) => ({
        ...item,
        ctr: item.views > 0 ? `${((item.clicks / item.views) * 100).toFixed(2)}%` : "0.00%",
      })),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 1. Health check
app.get("/api/health", (_req, res) => {
  res.json({
    status: "ok",
    service: "Executive Talks Media Business Intelligence Backend",
    timestamp: new Date().toISOString(),
    activeSockets: liveActiveUsers,
    database: pool ? "connected" : "disconnected",
  });
});

// 1a. Restricted Registration Pass Verification Endpoint (Admin Only)
// Public poster data for the delegate's own "I'm attending" poster (link in the confirmation e-mail).
// Only confirmed / paid / approved passes, and only what is printed on the poster anyway
// (no e-mail, phone, payment or invoice details). Rate limited like other registration lookups.
app.get("/api/poster-data/:regId", registrationLookupRateLimiter, async (req, res) => {
  try {
    const regId = String(req.params.regId || "").trim().slice(0, 80);
    if (!regId || !pool) return res.status(404).json({ success: false, message: "Pass not found." });
    let row: any = null;
    const [regRows]: any = await pool.query(
      "SELECT id, name, first_name, last_name, designation, organization, photo_url, event_id, event_title, payment_status, status FROM registrations WHERE id = ? LIMIT 1",
      [regId]
    );
    if (regRows && regRows.length > 0) row = regRows[0];
    if (!row || !isPaidOrConfirmed(row)) {
      return res.status(404).json({ success: false, message: "Poster is available once your pass is confirmed." });
    }
    let eventSlug = "";
    try {
      const [evRows]: any = await pool.query("SELECT slug FROM events WHERE id = ? OR slug = ? LIMIT 1", [row.event_id, row.event_id]);
      if (evRows && evRows.length > 0) eventSlug = evRows[0].slug || "";
    } catch {
      /* slug is optional */
    }
    return res.json({
      success: true,
      data: {
        regId: row.id,
        name: row.name || `${row.first_name || ""} ${row.last_name || ""}`.trim(),
        designation: row.designation || "",
        organization: row.organization || "",
        photo_url: typeof row.photo_url === "string" ? row.photo_url : "",
        event_id: row.event_id || "",
        event_slug: eventSlug || row.event_id || "",
        event_title: row.event_title || "",
      },
    });
  } catch (err: any) {
    console.error("[Poster] poster-data error:", err?.message || err);
    return res.status(500).json({ success: false, message: "Could not load poster details." });
  }
});

app.get("/api/verify-pass/:regId", async (req, res) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(403).json({
      success: false,
      restricted: true,
      message: "Access Restricted: Gate verification is restricted to authorized coordinators.",
    });
  }

  const token = authHeader.split(" ")[1] || "";
  // Same checks as authenticateAdmin: signature, expiry, logout revocation, deleted accounts
  if (!(await verifyAdminToken(token))) {
    return res.status(403).json({
      success: false,
      restricted: true,
      message: "Access Restricted: Invalid or expired coordinator session token.",
    });
  }

  const { regId } = req.params;
  try {
    if (pool) {
      // 1. Search registrations table
      const [regRows]: any = await pool.query(
        "SELECT * FROM registrations WHERE id = ? OR razorpay_order_id = ? OR payment_id = ?",
        [regId, regId, regId]
      );
      if (regRows.length > 0) {
        return res.json({ success: true, verified: true, data: regRows[0] });
      }

      // 2. Search delegate_registrations table
      const [delRows]: any = await pool.query(
        "SELECT * FROM delegate_registrations WHERE id = ?",
        [regId]
      );
      if (delRows.length > 0) {
        const d = delRows[0];
        return res.json({
          success: true,
          verified: true,
          data: {
            id: d.id,
            name: d.full_name,
            first_name: d.full_name.split(" ")[0],
            last_name: d.full_name.split(" ").slice(1).join(" "),
            email: d.official_email,
            phone: d.mobile_number,
            organization: d.company_name || d.organization,
            designation: d.designation,
            city: d.city,
            country: "India",
            registration_category: "Corporate Executive Delegate Pass",
            registering_city: d.location || d.city,
            referral_source: d.awards_nomination === "Yes" ? "Awards Nomination (Yes)" : "Direct Registration",
            event_title: `Corporate Delegate Platform (${d.company_name})`,
            payment_status: "Free",
            payment_amount: 0,
            print_count: d.print_count || 0,
            printed_at: d.printed_at,
            created_at: d.created_at,
          },
        });
      }
    }

    return res.status(404).json({
      success: false,
      verified: false,
      message: "Pass registration not found. Please verify the Registration ID.",
    });
  } catch (err: any) {
    console.error("Verify Pass API Error:", err);
    return res.status(500).json({ success: false, message: "Error verifying registration pass." });
  }
});
// 1b. Dynamic Sitemap XML for SEO
app.get("/sitemap.xml", async (_req, res) => {
  try {
    const baseUrl = "https://www.executivetalksmedia.in";
    let eventSlugs: string[] = [];

    if (pool) {
      await ensureEventsTable();
      const [rows]: any = await pool.query("SELECT slug FROM events WHERE status = 'published'");
      eventSlugs = rows.map((r: any) => r.slug);
    }

    const staticRoutes = [
      "",
      "/about",
      "/events",
      "/events/upcoming",
      "/events/past",
      "/events/register",
      "/events/partner",
      "/magazine",
      "/careers",
      "/gallery",
      "/contact",
    ];

    const now = new Date().toISOString().split("T")[0];

    let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
    xml += `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`;

    for (const route of staticRoutes) {
      xml += `  <url>\n`;
      xml += `    <loc>${baseUrl}${route}</loc>\n`;
      xml += `    <lastmod>${now}</lastmod>\n`;
      xml += `    <changefreq>daily</changefreq>\n`;
      xml += `    <priority>${route === "" ? "1.0" : "0.8"}</priority>\n`;
      xml += `  </url>\n`;
    }

    for (const slug of eventSlugs) {
      xml += `  <url>\n`;
      xml += `    <loc>${baseUrl}/events/${slug}</loc>\n`;
      xml += `    <lastmod>${now}</lastmod>\n`;
      xml += `    <changefreq>weekly</changefreq>\n`;
      xml += `    <priority>0.7</priority>\n`;
      xml += `  </url>\n`;
    }

    xml += `</urlset>`;

    res.setHeader("Content-Type", "application/xml");
    return res.send(xml);
  } catch (err) {
    console.error("Sitemap generation error:", err);
    return res.status(500).send("Error generating sitemap");
  }
});

// 1c. Robots.txt for Search Crawlers
app.get("/robots.txt", (_req, res) => {
  const robots = `User-agent: *\nAllow: /\nDisallow: /api/admin/\nDisallow: /admin/\n\nSitemap: https://www.executivetalksmedia.in/sitemap.xml\n`;
  res.setHeader("Content-Type", "text/plain");
  return res.send(robots);
});


// Helper functions to parse event timestamps and sort chronologically (live/upcoming first, past at the bottom)
function parseBackendEventTimestamp(evt: any): number {
  let dateStr = evt?.date || "";
  try {
    let locs = typeof evt?.locations === "string" ? JSON.parse(evt.locations) : evt?.locations;
    if (Array.isArray(locs) && locs[0]?.date) {
      dateStr = locs[0].date;
    }
  } catch (e) {}

  if (!dateStr || typeof dateStr !== "string") {
    return evt?.created_at ? new Date(evt.created_at).getTime() : 0;
  }

  const cleanStr = dateStr.trim().replace(/(\d+)(st|nd|rd|th)/gi, "$1");
  const parsed = Date.parse(cleanStr);
  if (!isNaN(parsed)) return parsed;

  const dmySlashMatch = cleanStr.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})/);
  if (dmySlashMatch) {
    const day = parseInt(dmySlashMatch[1], 10);
    const month = parseInt(dmySlashMatch[2], 10) - 1;
    const year = parseInt(dmySlashMatch[3], 10);
    const d = new Date(year, month, day);
    if (!isNaN(d.getTime())) return d.getTime();
  }

  const dmyMatch = cleanStr.match(/(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/);
  if (dmyMatch) {
    const p = Date.parse(`${dmyMatch[2]} ${dmyMatch[1]}, ${dmyMatch[3]}`);
    if (!isNaN(p)) return p;
  }

  const rangeMatch = cleanStr.match(/([A-Za-z]+)\s+(\d{1,2})\s*-\s*(\d{1,2}),?\s+(\d{4})/);
  if (rangeMatch && rangeMatch[1] && rangeMatch[2] && rangeMatch[4]) {
    const p = Date.parse(`${rangeMatch[1]} ${rangeMatch[2]}, ${rangeMatch[4]}`);
    if (!isNaN(p)) return p;
  }

  const yearMatch = cleanStr.match(/\b(20\d\d)\b/);
  if (yearMatch && yearMatch[1]) {
    return new Date(parseInt(yearMatch[1], 10), 0, 1).getTime();
  }

  return evt?.created_at ? new Date(evt.created_at).getTime() : 0;
}

function sortBackendEventsChronologically(eventList: any[]): any[] {
  if (!Array.isArray(eventList) || eventList.length === 0) return [];
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime();
  const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();

  const live: any[] = [];
  const upcoming: any[] = [];
  const past: any[] = [];

  eventList.forEach((evt) => {
    if (evt?.status === "live" || evt?.is_live === 1 || evt?.is_live === true) {
      live.push(evt);
      return;
    }
    if (evt?.status === "past" || evt?.status === "completed") {
      past.push(evt);
      return;
    }
    const t = parseBackendEventTimestamp(evt);
    if (!t) {
      upcoming.push(evt);
    } else if (t >= todayStart && t <= todayEnd) {
      live.push(evt);
    } else if (t < todayStart) {
      past.push(evt);
    } else {
      upcoming.push(evt);
    }
  });

  upcoming.sort((a, b) => parseBackendEventTimestamp(a) - parseBackendEventTimestamp(b));
  past.sort((a, b) => parseBackendEventTimestamp(b) - parseBackendEventTimestamp(a));

  return [...live, ...upcoming, ...past];
}

// 2. Events listing (Public API with DB query, fast cache & dynamic multi-filter support)
app.get("/api/events", async (req, res) => {
  const { status, featured, category, city, search } = req.query;
  const cacheKey = `events_list_${status || "all"}_${featured || "all"}_${category || "all"}_${city || "all"}_${search || ""}`;
  const cached = getFastCache(cacheKey);
  if (cached) {
    return res.json(cached);
  }

  try {
    if (pool) {
      await ensureEventsTable();
      let query = "SELECT * FROM events WHERE (status != 'archived' AND status != 'draft')";
      const params: any[] = [];

      if (featured === "true" || featured === "1") {
        query += " AND is_featured = 1";
      }
      if (status && status !== "all") {
        query = "SELECT * FROM events WHERE status != 'archived' AND status = ?";
        params.push(status);
        if (featured === "true" || featured === "1") {
          query += " AND is_featured = 1";
        }
      }
      if (category && category !== "all") {
        query += " AND (LOWER(category) LIKE ? OR LOWER(title) LIKE ?)";
        params.push(`%${String(category).toLowerCase()}%`, `%${String(category).toLowerCase()}%`);
      }
      if (city && city !== "all") {
        query += " AND (LOWER(city) LIKE ? OR LOWER(locations) LIKE ?)";
        params.push(`%${String(city).toLowerCase()}%`, `%${String(city).toLowerCase()}%`);
      }
      if (search && String(search).trim()) {
        const q = `%${String(search).toLowerCase().trim()}%`;
        query += " AND (LOWER(title) LIKE ? OR LOWER(description) LIKE ? OR LOWER(venue) LIKE ? OR LOWER(city) LIKE ?)";
        params.push(q, q, q, q);
      }

      const [rows]: any = await pool.query(query, params);
      const sortedRows = sortBackendEventsChronologically(rows);
      const responseData = { success: true, data: sortedRows };
      setFastCache(cacheKey, responseData, 30);
      return res.json(responseData);
    }

    // Static fallback
    const fallbackData = [
      {
        id: "hr-recall-2k26",
        slug: "hr-recall-2k26",
        title: "HR RECALL 2K26",
        category: "HR & Talent",
        date: "2026-12-11",
        city: "Hyderabad, India",
        venue: "Centenary Convention Centre",
        time: "08:30 AM — 03:00 PM IST",
        speakers: 24,
        status: "published",
        is_featured: 1,
        image: "/assets/event-hr.jpg",
        description: "India's landmark HR leadership conference — where 2,000+ HR professionals, CHROs and business decision-makers unite.",
      },
      {
        id: "cfo-leadership-summit",
        slug: "cfo-leadership-summit-2026",
        title: "India CFO & Finance Leadership Summit 2026",
        category: "Conference & Leadership",
        date: "2026-11-18",
        city: "Bengaluru",
        venue: "The Leela Palace, UB City",
        time: "09:30 AM — 06:00 PM IST",
        speakers: 28,
        status: "published",
        is_featured: 1,
        image: "/assets/event-cfo.jpg",
        description: "Reinventing capital allocation, enterprise risk, treasury compliance & AI-driven financial strategies.",
      },
      {
        id: "creator-event-2026",
        slug: "creator-event-2026",
        title: "Creator Event & Media Summit",
        category: "Awards & Recognition",
        date: "2026-09-20",
        city: "Hyderabad, Vizag",
        venue: "Novotel HICC & Beach Convention Center",
        time: "10:00 AM — 06:00 PM IST",
        speakers: 20,
        status: "published",
        is_featured: 0,
        image: "/assets/hero-summit.jpg",
        description: "The premier gathering where content creators, digital marketers, and brand executives build scalable business models.",
      },
      {
        id: "hr-leadership-summit-2026",
        slug: "hr-leadership-summit-excellence-awards-2026",
        title: "HR Leadership Summit & Excellence Awards 2026",
        category: "HR & Talent",
        date: "2026-10-15",
        city: "Hyderabad",
        venue: "HICC Novotel, Hitec City",
        time: "12:00 PM — 04:00 PM IST",
        speakers: 18,
        status: "published",
        is_featured: 0,
        image: "/assets/event-hr.jpg",
        description: "National HR Leadership Summit & Excellence Awards honoring visionary Chief Human Resources Officers.",
      },
      {
        id: "tech-enterprise-summit",
        slug: "tech-enterprise-summit-2026",
        title: "Enterprise Technology & AI Leadership Conclave",
        category: "Tech Conclave",
        date: "2026-12-05",
        city: "Hyderabad",
        venue: "HICC Novotel, Hitec City",
        time: "09:30 AM — 05:30 PM IST",
        speakers: 34,
        status: "published",
        is_featured: 1,
        image: "/assets/hero-summit.jpg",
        description: "Connecting CIOs, CTOs, and tech leaders deploying generative AI, cloud infrastructure & cybersecurity.",
      },
      {
        id: "gcc-global-capability-summit",
        slug: "gcc-global-capability-summit",
        title: "Global Leadership Summit Perth & India GCC Conclave",
        category: "Conference & Leadership",
        date: "2027-01-14",
        city: "Pune",
        venue: "Ritz-Carlton, Yerwada",
        time: "09:00 AM — 05:00 PM IST",
        speakers: 24,
        status: "published",
        is_featured: 1,
        image: "/assets/hero-leadership.jpg",
        description: "Accelerating Global Capability Center scale, engineering talent acquisition & cross-border operating models.",
      },
    ];

    const responseData = { success: true, data: fallbackData };
    setFastCache(cacheKey, responseData, 60);
    res.json(responseData);
  } catch (err) {
    console.error("Fetch Public Events Error:", err);
    res.status(500).json({ success: false, message: "Failed to load events." });
  }
});

// 2b. Single Event Detail Endpoint (by slug or ID with Fuzzy & Hash Resilience)
app.get("/api/events/:slug", async (req, res) => {
  const { slug } = req.params;
  const cacheKey = `event_slug_${slug}`;
  const cached = getFastCache(cacheKey);
  if (cached) {
    return res.json(cached);
  }

  const staticFallbacks = [
    {
      id: "hr-recall-2k26",
      slug: "hr-recall-2k26",
      title: "HR RECALL 2K26",
      category: "HR & Talent",
      date: "2026-12-11",
      city: "Hyderabad, India",
      venue: "Centenary Convention Centre",
      time: "08:30 AM — 03:00 PM IST",
      speakers: 24,
      status: "published",
      is_featured: 1,
      image: "/assets/event-hr.jpg",
      description: "India's landmark HR leadership conference — where 2,000+ HR professionals, CHROs and business decision-makers unite.",
    },
    {
      id: "cfo-leadership-summit",
      slug: "cfo-leadership-summit-2026",
      title: "India CFO & Finance Leadership Summit 2026",
      category: "Conference & Leadership",
      date: "2026-11-18",
      city: "Bengaluru",
      venue: "The Leela Palace, UB City",
      time: "09:30 AM — 06:00 PM IST",
      speakers: 28,
      status: "published",
      is_featured: 1,
      image: "/assets/event-cfo.jpg",
      description: "Reinventing capital allocation, enterprise risk, treasury compliance & AI-driven financial strategies.",
    },
    {
      id: "creator-event-2026",
      slug: "creator-event-2026",
      title: "Creator Event & Media Summit",
      category: "Awards & Recognition",
      date: "2026-09-20",
      city: "Hyderabad, Vizag",
      venue: "Novotel HICC & Beach Convention Center",
      time: "10:00 AM — 06:00 PM IST",
      speakers: 20,
      status: "published",
      is_featured: 0,
      image: "/assets/hero-summit.jpg",
      description: "The premier gathering where content creators, digital marketers, and brand executives build scalable business models.",
    },
    {
      id: "hr-leadership-summit-2026",
      slug: "hr-leadership-summit-excellence-awards-2026",
      title: "HR Leadership Summit & Excellence Awards 2026",
      category: "HR & Talent",
      date: "2026-10-15",
      city: "Hyderabad",
      venue: "HICC Novotel, Hitec City",
      time: "12:00 PM — 04:00 PM IST",
      speakers: 18,
      status: "published",
      is_featured: 0,
      image: "/assets/event-hr.jpg",
      description: "National HR Leadership Summit & Excellence Awards honoring visionary Chief Human Resources Officers.",
    },
    {
      id: "tech-enterprise-summit",
      slug: "tech-enterprise-summit-2026",
      title: "Enterprise Technology & AI Leadership Conclave",
      category: "Tech Conclave",
      date: "2026-12-05",
      city: "Hyderabad",
      venue: "HICC Novotel, Hitec City",
      time: "09:30 AM — 05:30 PM IST",
      speakers: 34,
      status: "published",
      is_featured: 1,
      image: "/assets/hero-summit.jpg",
      description: "Connecting CIOs, CTOs, and tech leaders deploying generative AI, cloud infrastructure & cybersecurity.",
    },
    {
      id: "gcc-global-capability-summit",
      slug: "gcc-global-capability-summit",
      title: "Global Leadership Summit Perth & India GCC Conclave",
      category: "Conference & Leadership",
      date: "2027-01-14",
      city: "Pune",
      venue: "Ritz-Carlton, Yerwada",
      time: "09:00 AM — 05:00 PM IST",
      speakers: 24,
      status: "published",
      is_featured: 1,
      image: "/assets/hero-leadership.jpg",
      description: "Accelerating Global Capability Center scale, engineering talent acquisition & cross-border operating models.",
    },
  ];

  try {
    if (pool) {
      const rawSlug = String(slug || "").trim();
      const decodedSlug = decodeURIComponent(rawSlug).trim();
      const normalizedSlug = decodedSlug.toLowerCase().replace(/\s+/g, "-");
      const cleanSlug = normalizedSlug.replace(/-\d+$/, "");

      // 1. Exact match across slug variants, ID, and stripped suffix
      let [rows]: any = await pool.query(
        `SELECT * FROM events 
         WHERE slug = ? OR slug = ? OR slug = ? OR id = ? OR id = ? OR slug = ? OR slug LIKE ?
         ORDER BY (status = 'published') DESC, id DESC LIMIT 1`,
        [rawSlug, decodedSlug, normalizedSlug, rawSlug, decodedSlug, cleanSlug, `${cleanSlug}%`]
      );

      // 2. If still not found, try fuzzy prefix & title matching
      if (rows.length === 0) {
        const firstWords = cleanSlug.split("-").slice(0, 3).join("-");
        const titleWords = cleanSlug.replace(/-/g, " ");
        const [fuzzyRows]: any = await pool.query(
          `SELECT * FROM events 
           WHERE slug LIKE ? OR title LIKE ? OR slug LIKE ?
           ORDER BY (status = 'published') DESC, id DESC LIMIT 1`,
          [`%${firstWords}%`, `%${titleWords}%`, `%${cleanSlug}%`]
        );
        if (fuzzyRows.length > 0) {
          rows = fuzzyRows;
        }
      }

      if (rows.length > 0) {
        const foundEvt = rows[0];
        const isAdmin = Boolean(req.headers.authorization || req.query.preview === "true");
        if ((foundEvt.status === "draft" || foundEvt.status === "archived") && !isAdmin) {
          return res.status(404).json({ success: false, message: "This event is currently unpublished." });
        }
        if (!foundEvt.image || typeof foundEvt.image !== "string" || !foundEvt.image.trim()) {
          const t = (foundEvt.title || "").toLowerCase();
          if (t.includes("hr") || t.includes("recaller") || t.includes("talent")) foundEvt.image = "/assets/event-hr.jpg";
          else if (t.includes("cfo") || t.includes("finance")) foundEvt.image = "/assets/event-cfo.jpg";
          else if (t.includes("tech") || t.includes("ai") || t.includes("creator")) foundEvt.image = "/assets/hero-summit.jpg";
          else if (t.includes("gcc") || t.includes("leadership")) foundEvt.image = "/assets/hero-leadership.jpg";
          else foundEvt.image = "/assets/event-hr.jpg";
        }
        foundEvt.terms_data = await getEventTerms(foundEvt.id);

        // Attach dynamic pricing plans and payment settings configured by Admin
        try {
          const cleanSlugStr = slug.replace(/-\d+$/, "");
          const [paymentRows]: any = await pool.query(
            "SELECT * FROM event_payment_settings WHERE event_id = ? OR event_slug = ? OR event_id = ? OR event_slug = ? OR event_slug LIKE ? LIMIT 1",
            [foundEvt.id, foundEvt.slug, cleanSlugStr, cleanSlugStr, `${cleanSlugStr}%`]
          );
          if (paymentRows && paymentRows.length > 0) {
            const pay = paymentRows[0];
            foundEvt.pricing_plans = pay.pricing_plans;
            foundEvt.early_bird_enabled = pay.early_bird_enabled;
            foundEvt.early_bird_price = pay.early_bird_price;
            foundEvt.early_bird_start_date = pay.early_bird_start_date;
            foundEvt.early_bird_end_date = pay.early_bird_end_date;
            foundEvt.gst_percentage = pay.gst_percentage;
            foundEvt.gst_included = pay.gst_included;
            foundEvt.registration_fee = pay.registration_fee;
            foundEvt.payment_status = pay.payment_status;
            // Coupons the admin created and that can be used now (no internal fields)
            const pubPay = publicPaymentSettings(pay);
            foundEvt.coupons = [];
            foundEvt.coupons_enabled = pay.coupons_enabled;
            foundEvt.public_coupons = pubPay.public_coupons;
            foundEvt.has_active_coupons = pubPay.has_active_coupons;
            foundEvt.pricing_available = String(pay.payment_status || "Enabled").toLowerCase() === "enabled" || String(pay.payment_status || "Enabled").toLowerCase() === "published";
            foundEvt.award_nomination_enabled = pay.award_nomination_enabled;
            foundEvt.award_nomination_fee = pay.award_nomination_fee;
            foundEvt.free_award_nomination_enabled = pay.free_award_nomination_enabled !== undefined ? pay.free_award_nomination_enabled : pay.award_nomination_enabled;
            foundEvt.free_award_nomination_fee = pay.free_award_nomination_fee !== undefined ? pay.free_award_nomination_fee : 0;
            foundEvt.award_categories = pay.award_categories;
            foundEvt.award_team_categories = pay.team_award_categories || pay.award_team_categories;
            foundEvt.team_award_nomination_enabled = pay.team_award_nomination_enabled;
            foundEvt.team_award_nomination_fee = pay.team_award_nomination_fee;
            foundEvt.free_team_award_nomination_enabled = pay.free_team_award_nomination_enabled !== undefined ? pay.free_team_award_nomination_enabled : pay.team_award_nomination_enabled;
            foundEvt.free_team_award_nomination_fee = pay.free_team_award_nomination_fee !== undefined ? pay.free_team_award_nomination_fee : 0;
            foundEvt.team_award_categories = pay.team_award_categories || pay.award_team_categories;
            foundEvt.org_award_nomination_enabled = pay.org_award_nomination_enabled;
            foundEvt.org_award_nomination_fee = pay.org_award_nomination_fee;
            foundEvt.free_org_award_nomination_enabled = pay.free_org_award_nomination_enabled !== undefined ? pay.free_org_award_nomination_enabled : pay.org_award_nomination_enabled;
            foundEvt.free_org_award_nomination_fee = pay.free_org_award_nomination_fee !== undefined ? pay.free_org_award_nomination_fee : 0;
            foundEvt.org_award_categories = pay.org_award_categories;
            foundEvt.attending_poster_enabled = pay.attending_poster_enabled;
            foundEvt.attending_poster_whatsapp = pay.attending_poster_whatsapp;
          }
        } catch (payErr) {
          console.warn("[/api/events/:slug] Failed to attach payment settings:", payErr);
        }

        const resData = { success: true, event: foundEvt };
        setFastCache(cacheKey, resData, 60);
        return res.json(resData);
      }
    }

    // Static fallback match
    const cleanSlug = slug.replace(/-\d+$/, "").toLowerCase();
    const fallbackMatch = staticFallbacks.find((e: any) =>
      e.slug.toLowerCase() === cleanSlug ||
      e.id.toLowerCase() === cleanSlug ||
      cleanSlug.includes(e.slug.toLowerCase()) ||
      e.slug.toLowerCase().includes(cleanSlug)
    ) || staticFallbacks[0];

    const fallbackResponse = { success: true, event: fallbackMatch };
    setFastCache(cacheKey, fallbackResponse, 60);
    return res.json(fallbackResponse);
  } catch (err) {
    console.error("Fetch Single Event Error:", err);
    return res.json({
      success: true,
      event: staticFallbacks[0],
    });
  }
});


// 2c. Create Razorpay Order Endpoint
app.post("/api/payments/create-order", async (req, res) => {
  try {
    const { amount, currency = "INR", receipt, registrationId } = req.body;
    if (!amount || isNaN(Number(amount)) || Number(amount) < 1 || Number(amount) > 1000000) {
      return res.status(400).json({ success: false, message: "Invalid payment amount." });
    }
    if (!razorpayClient) {
      return res.status(503).json({ success: false, message: "Online payments are temporarily unavailable. Please try again later." });
    }

    const regRef = String(registrationId || (typeof receipt === "string" ? receipt.replace(/^rcpt_/, "") : "") || "").slice(0, 60);
    const options = {
      amount: Math.round(Number(amount) * 100), // Amount in paise
      currency: currency === "INR" ? "INR" : "INR",
      receipt: String(receipt || `rcpt_${Date.now()}`).slice(0, 40),
      payment_capture: 1,
      notes: regRef ? { registration_id: regRef } : undefined,
    };

    let order: any;
    try {
      order = await razorpayClient.orders.create(options);
    } catch (rzpErr: any) {
      // Razorpay refused the order: log the real reason and tell the buyer something useful
      const info = razorpayErrorInfo(rzpErr);
      console.error(
        `[Razorpay] Order creation refused (HTTP ${info.status || "?"} ${info.code}): ${info.description}` +
          (info.isAuth
            ? " -> RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET on the server are wrong or from different modes (live vs test)."
            : "")
      );
      res.locals.publicErrorMessage = true;
      return res.status(502).json({
        success: false,
        message: info.isAuth
          ? "Online payment is not available right now because of a payment gateway setup issue on our side. Please contact registration@executivetalksmedia.in and we will help you complete your registration."
          : `The payment gateway could not start this payment: ${info.description}`,
      });
    }
    console.log(`[Razorpay] Created order ${order.id} for amount ₹${amount}`);
    return res.json({
      success: true,
      key: razorpayKeyId,
      order,
    });
  } catch (err: any) {
    console.error("[Razorpay] Order creation error:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to create Razorpay order." });
  }
});

// 2d. Verify Razorpay Payment Signature Endpoint (Unified Handler)
async function handlePaymentVerification(req: any, res: any) {
  try {
    const { 
      razorpay_order_id, razorpay_payment_id, razorpay_signature, registrationId, paymentAmount, couponApplied,
      passName, passPrice, gstAmount, discountAmount,
      awardNomination, awardCategory, awardTeamCategory, awardNominationFee,
      teamAwardNomination, teamAwardCategory, teamAwardFee,
      orgAwardNomination, orgAwardCategory, orgAwardFee,
      attendingPoster,
      photo_url,
      photoUrl
    } = req.body;

    const userPhoto = photo_url || photoUrl || null;

    const numAmount = Number(paymentAmount) || 0;

    // Handle Free / ₹0 passes cleanly
    if (numAmount <= 0) {
      if (pool && registrationId) {
        const existingReg = await getRegistrationById(registrationId);
        if (!existingReg) {
          return res.status(404).json({ success: false, message: "Registration not found." });
        }
        if (isPaidOrConfirmed(existingReg)) {
          return res.json({
            success: true,
            message: "This registration is already confirmed.",
            paymentId: existingReg.payment_id,
            registration: toPublicRegistration(existingReg),
          });
        }
        const freeAllowed = await isFreeRegistrationAllowed(
          existingReg.event_id,
          passName || existingReg.pass_name,
          couponApplied || existingReg.coupon_applied
        );
        if (!freeAllowed) {
          console.warn(`[Security] Blocked ₹0 confirmation for paid pass on registration ${registrationId}`);
          return res.status(400).json({ success: false, message: "This pass requires payment. Please complete the payment to confirm your registration." });
        }
        await pool.query(
          `UPDATE registrations SET 
            payment_status = 'Approved (Free Pass)',
            status = 'Confirmed',
            payment_id = COALESCE(?, 'FREE-PASS'),
            payment_amount = 0,
            coupon_applied = COALESCE(?, coupon_applied, 'Free Pass'),
            team_award_nomination = COALESCE(?, team_award_nomination),
            team_award_category = COALESCE(?, team_award_category),
            team_award_fee = COALESCE(?, team_award_fee),
            org_award_nomination = COALESCE(?, org_award_nomination),
            org_award_category = COALESCE(?, org_award_category),
            org_award_fee = COALESCE(?, org_award_fee),
            attending_poster = COALESCE(?, attending_poster),
            photo_url = COALESCE(?, photo_url)
          WHERE id = ?`,
          [
            razorpay_payment_id || 'FREE-PASS', couponApplied || null,
            teamAwardNomination || null, teamAwardCategory || null, teamAwardFee ? Number(teamAwardFee) : null,
            orgAwardNomination || null, orgAwardCategory || null, orgAwardFee ? Number(orgAwardFee) : null,
            attendingPoster || null,
            userPhoto,
            registrationId
          ]
        );

        const [rows]: any = await pool.query("SELECT * FROM registrations WHERE id = ?", [registrationId]);
        if (rows && rows.length > 0) {
          const reg = rows[0];
          const emailSent = await sendRegistrationConfirmationEmail({
            registrationId: reg.id,
            firstName: reg.first_name || (reg.name ? reg.name.split(" ")[0] : "Delegate"),
            lastName: reg.last_name || "",
            fullName: reg.name,
            email: reg.email,
            phone: reg.phone,
            organization: reg.organization,
            designation: reg.designation,
            city: reg.city,
            country: reg.country || "India",
            registrationCategory: reg.pass_name || reg.registration_category || "Executive Delegate",
            registeringCity: reg.registering_city || reg.city || "Mumbai",
            referralSource: reg.referral_source || "Online Checkout",
            eventId: reg.event_id,
            eventTitle: reg.event_title,
            paymentStatus: "Approved (Free Pass)",
            paymentId: "FREE-PASS",
            paymentAmount: 0,
            passPrice: 0,
            gstAmount: 0,
            discountAmount: 0,
            awardNomination: reg.award_nomination || awardNomination || "No",
            awardCategory: reg.award_category || awardCategory || "",
            awardTeamCategory: reg.award_team_category || awardTeamCategory || "",
            couponApplied: reg.coupon_applied || couponApplied || "Free Pass",
            createdAt: reg.created_at,
          });

          if (io) {
            io.to(ADMIN_ROOM).emit("new_registration", {
              registration: toPublicRegistration(reg),
              message: `🎉 Free Delegate pass confirmed for ${reg.name} - ${reg.event_title}! Pass emailed automatically.`,
            });
            io.emit("event_payment_updated", {
              eventId: reg.event_id,
              registrationId: reg.id,
              paymentStatus: "Approved (Free Pass)",
            });
          }

          return res.json({
            success: true,
            message: "Free pass verified and confirmation ticket emailed.",
            paymentId: "FREE-PASS",
            emailSent,
            registration: toPublicRegistration(reg),
          });
        }
      }
    }

    // The payment id is required; the signature is checked when present, but the deciding check is
    // always the server-side lookup with Razorpay (status, order, registration, amount, reuse).
    if (!razorpay_payment_id || typeof razorpay_payment_id !== "string") {
      return res.status(400).json({ success: false, message: "Missing Razorpay verification parameters." });
    }

    // SECURITY: no "simulated" / test bypass — every payment is verified with Razorpay itself.
    let isSignatureValid = false;
    if (razorpayKeySecret && typeof razorpay_signature === "string") {
      try {
        const generatedSignature = crypto
          .createHmac("sha256", razorpayKeySecret)
          .update(`${razorpay_order_id}|${razorpay_payment_id}`)
          .digest("hex");
        const a = Buffer.from(generatedSignature);
        const b = Buffer.from(razorpay_signature);
        isSignatureValid = a.length === b.length && crypto.timingSafeEqual(a, b);
      } catch (sigErr) {
        console.warn("[Razorpay] Signature calculation error:", sigErr);
      }
    }

    // Always confirm with Razorpay: real status, correct order, actual amount, not reused
    const apiCheck = await verifyRazorpayPaymentServerSide(razorpay_payment_id, razorpay_order_id, registrationId);
    const existingReg = registrationId ? await getRegistrationById(registrationId) : null;

    if (!apiCheck.ok && apiCheck.reason === "This payment has already been used for another registration.") {
      console.warn(`[Security] Payment ${razorpay_payment_id} replay attempt for registration ${registrationId}`);
      return res.status(400).json({ success: false, message: apiCheck.reason });
    }

    // Genuine signature but Razorpay API unreachable: keep the payment on record for admin review
    if (isSignatureValid && !apiCheck.ok) {
      if (pool && registrationId && existingReg && !isPaidOrConfirmed(existingReg)) {
        await pool.query(
          "UPDATE registrations SET payment_status = 'Paid (Verification Pending)', status = 'Pending', payment_id = ?, razorpay_order_id = ?, payment_signature = ? WHERE id = ?",
          [razorpay_payment_id, razorpay_order_id, razorpay_signature, registrationId]
        );
      }
      console.warn(`[Razorpay] Signature OK but API check failed for ${razorpay_payment_id}: ${apiCheck.reason}`);
      return res.status(202).json({
        success: false,
        pending: true,
        message: "Payment received. Your confirmation is being verified and will be emailed shortly.",
      });
    }

    const isVerified = apiCheck.ok;
    const verifiedAmount = apiCheck.amount;

    // Underpayment guard: amount actually paid must cover the cheapest legitimate price for this pass
    if (isVerified && existingReg) {
      const minimum = await getMinimumLegitAmount(
        existingReg.event_id,
        passName || existingReg.pass_name,
        couponApplied || existingReg.coupon_applied
      );
      if (minimum !== null && verifiedAmount + 1 < minimum) {
        console.warn(`[Security] Underpayment on ${registrationId}: paid ₹${verifiedAmount}, minimum ₹${minimum}`);
        if (pool && !isPaidOrConfirmed(existingReg)) {
          await pool.query(
            "UPDATE registrations SET payment_status = 'Paid (Amount Mismatch - Review)', status = 'Pending', payment_id = ?, razorpay_order_id = ?, payment_signature = ?, payment_amount = ? WHERE id = ?",
            [razorpay_payment_id, razorpay_order_id, razorpay_signature || null, verifiedAmount, registrationId]
          );
        }
        return res.status(400).json({
          success: false,
          message: "The amount paid does not match the selected pass. Our team will contact you to resolve this.",
        });
      }
    }

    if (isVerified) {
      console.log(`[Razorpay] Payment verified successfully! Payment ID: ${razorpay_payment_id} (₹${verifiedAmount}${isSignatureValid ? ", HMAC + API" : ", API"})`);

      let emailSent = false;
      let reg: any = null;

      if (pool && registrationId) {
        const finalPaid = verifiedAmount; // actual amount received by Razorpay, never the client's figure
        await pool.query(
          `UPDATE registrations SET 
            payment_status = 'Paid', 
            status = 'Confirmed',
            payment_id = ?, 
            razorpay_order_id = ?, 
            payment_signature = ?, 
            payment_amount = CASE WHEN ? > 0 THEN ? ELSE payment_amount END,
            pass_name = COALESCE(?, pass_name),
            pass_price = COALESCE(?, pass_price),
            gst_amount = COALESCE(?, gst_amount),
            discount_amount = COALESCE(?, discount_amount),
            award_nomination = COALESCE(?, award_nomination),
            award_category = COALESCE(?, award_category),
            award_team_category = COALESCE(?, award_team_category),
            award_nomination_fee = COALESCE(?, award_nomination_fee),
            team_award_nomination = COALESCE(?, team_award_nomination),
            team_award_category = COALESCE(?, team_award_category),
            team_award_fee = COALESCE(?, team_award_fee),
            org_award_nomination = COALESCE(?, org_award_nomination),
            org_award_category = COALESCE(?, org_award_category),
            org_award_fee = COALESCE(?, org_award_fee),
            attending_poster = COALESCE(?, attending_poster),
            photo_url = COALESCE(?, photo_url)
          WHERE id = ?`,
          [
            razorpay_payment_id, razorpay_order_id, razorpay_signature, finalPaid, finalPaid,
            passName || null,
            (passPrice !== undefined && passPrice !== null) ? Number(passPrice) : null,
            gstAmount ? Number(gstAmount) : null,
            discountAmount ? Number(discountAmount) : null,
            awardNomination || null, awardCategory || null, awardTeamCategory || null,
            (awardNominationFee !== undefined && awardNominationFee !== null && awardNominationFee !== "") ? Number(awardNominationFee) : null,
            teamAwardNomination || null, teamAwardCategory || null,
            (teamAwardFee !== undefined && teamAwardFee !== null && teamAwardFee !== "") ? Number(teamAwardFee) : null,
            orgAwardNomination || null, orgAwardCategory || null,
            (orgAwardFee !== undefined && orgAwardFee !== null && orgAwardFee !== "") ? Number(orgAwardFee) : null,
            attendingPoster || null,
            userPhoto,
            registrationId
          ]
        );

        const [rows]: any = await pool.query("SELECT * FROM registrations WHERE id = ?", [registrationId]);
        if (rows && rows.length > 0) {
          reg = rows[0];
          emailSent = await sendRegistrationConfirmationEmail({
            registrationId: reg.id,
            firstName: reg.first_name || (reg.name ? reg.name.split(" ")[0] : "Delegate"),
            lastName: reg.last_name || "",
            fullName: reg.name,
            email: reg.email,
            phone: reg.phone,
            organization: reg.organization,
            designation: reg.designation,
            city: reg.city,
            country: reg.country || "India",
            registrationCategory: reg.pass_name || reg.registration_category || "Executive Delegate",
            registeringCity: reg.registering_city || reg.city || "Mumbai",
            referralSource: reg.referral_source || "Online Checkout",
            eventId: reg.event_id,
            eventTitle: reg.event_title,
            paymentStatus: "Paid",
            paymentId: razorpay_payment_id,
            razorpayOrderId: razorpay_order_id,
            paymentAmount: Number(reg.payment_amount) || Number(paymentAmount) || 0,
            passPrice: Number(reg.pass_price) || Number(passPrice) || 0,
            gstAmount: Number(reg.gst_amount) || Number(gstAmount) || 0,
            discountAmount: Number(reg.discount_amount) || Number(discountAmount) || 0,
            awardNomination: reg.award_nomination || awardNomination || "No",
            awardCategory: reg.award_category || awardCategory || "",
            awardTeamCategory: reg.award_team_category || awardTeamCategory || "",
            awardNominationFee: Number(reg.award_nomination_fee) || Number(awardNominationFee) || 0,
            teamAwardNomination: reg.team_award_nomination || teamAwardNomination || "No",
            teamAwardCategory: reg.team_award_category || teamAwardCategory || "",
            teamAwardFee: Number(reg.team_award_fee) || Number(teamAwardFee) || 0,
            orgAwardNomination: reg.org_award_nomination || orgAwardNomination || "No",
            orgAwardCategory: reg.org_award_category || orgAwardCategory || "",
            orgAwardFee: Number(reg.org_award_fee) || Number(orgAwardFee) || 0,
            couponApplied: reg.coupon_applied || couponApplied,
            createdAt: reg.created_at,
          });

          if (io) {
            io.to(ADMIN_ROOM).emit("new_registration", {
              registration: toPublicRegistration(reg),
              message: `🎉 Payment Confirmed! ${reg.name} registered for ${reg.event_title}! Pass emailed automatically.`,
            });
            io.emit("event_payment_updated", {
              eventId: reg.event_id,
              registrationId: reg.id,
              paymentStatus: "Paid",
            });
          }
        }
      }

      return res.json({
        success: true,
        message: "Payment verified successfully! Registration pass and tax receipt sent to email.",
        paymentId: razorpay_payment_id,
        emailSent,
        registration: toPublicRegistration(reg),
      });
    } else {
      console.warn(`[Razorpay] Verification failed for payment ${razorpay_payment_id}`);
      return res.status(400).json({ success: false, message: "Payment signature verification failed." });
    }
  } catch (err: any) {
    console.error("[Razorpay] Verification error:", err);
    return res.status(500).json({ success: false, message: err.message || "Error verifying payment signature." });
  }
}

// Razorpay webhook (backup confirmation): if the buyer closes the browser right after paying,
// Razorpay still tells the server. Enabled only when RAZORPAY_WEBHOOK_SECRET is set on the server.
// Razorpay Dashboard → Settings → Webhooks → URL https://executivetalksmedia.in/api/payments/razorpay-webhook,
// events: payment.captured, payment.authorized, order.paid, and the same secret.
app.post(RAZORPAY_WEBHOOK_PATH, async (req: any, res) => {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET || "";
  if (!secret) return res.status(503).json({ success: false, message: "Webhook not configured." });
  const signature = String(req.headers["x-razorpay-signature"] || "");
  const raw: Buffer | undefined = req.rawBody;
  if (!signature || !raw) return res.status(400).json({ success: false });
  const expected = crypto.createHmac("sha256", secret).update(raw).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    console.warn("[Razorpay webhook] Invalid signature");
    return res.status(400).json({ success: false });
  }

  // Answer quickly; Razorpay retries on errors, and confirmation is idempotent anyway
  res.json({ success: true });
  try {
    const event = String(req.body?.event || "");
    if (!["payment.captured", "payment.authorized", "order.paid"].includes(event)) return;
    const paymentEntity = req.body?.payload?.payment?.entity;
    const paymentId = paymentEntity?.id;
    if (!paymentId || !razorpayClient) return;
    // Give the buyer's own browser confirmation a head start, so the pass e-mail is not sent twice
    await new Promise((r) => setTimeout(r, 20000));
    const regRef = (await getPaymentRegistrationRef(paymentEntity)) || String(req.body?.payload?.order?.entity?.notes?.registration_id || "");
    if (!regRef) {
      console.warn(`[Razorpay webhook] ${paymentId}: no registration id in notes, needs manual review`);
      return;
    }
    const check = await verifyRazorpayPaymentServerSide(paymentId, paymentEntity.order_id || null, regRef);
    if (!check.ok) {
      console.warn(`[Razorpay webhook] ${paymentId} for ${regRef} not confirmed: ${check.reason}`);
      return;
    }
    await confirmRegistrationFromRazorpay(regRef, paymentId, check.orderId || null, check.amount, "webhook");
  } catch (err: any) {
    console.error("[Razorpay webhook] Processing error:", err?.message || err);
  }
});

app.post("/api/payments/verify-payment", handlePaymentVerification);
app.post("/api/payments/verify", handlePaymentVerification);

// --- MULTI-STEP REGISTRATION WIZARD ENDPOINTS ---

// 1. POST /api/registrations/start - Step 1: Save Personal & Executive Details
app.post("/api/registrations/start", async (req, res) => {
  try {
    const {
      firstName,
      lastName,
      workEmail,
      contactNumber,
      designation,
      companyName,
      city,
      country = "India",
      industry,
      linkedinUrl,
      category,
      participationPreference,
      interestTracks,
      specialRequirements,
      eventId = "hr-recall-2k26",
      eventSlug,
      eventTitle = "HR RECALL 2K26",
      photo_url,
      photoUrl,
    } = req.body;
    const userPhoto = photo_url || photoUrl || null;

    if (!workEmail || !firstName || !lastName || !contactNumber || !companyName || !designation || !city) {
      return res.status(400).json({ success: false, message: "Please fill in all mandatory personal and company details." });
    }

    if (!isValidEmail(workEmail)) {
      return res.status(400).json({ success: false, message: "Please provide a valid official work email address." });
    }

    if (!isValidPhone(contactNumber)) {
      return res.status(400).json({ success: false, message: "Please provide a valid 10-digit contact mobile number." });
    }

    if (!isValidName(firstName) || !isValidName(lastName)) {
      return res.status(400).json({ success: false, message: "Please provide valid First and Last names containing alphabets." });
    }

    if (!isValidDesignation(designation)) {
      return res.status(400).json({ success: false, message: "Please enter a valid job designation (e.g. Chief Human Resources Officer, VP, Director)." });
    }

    if (!isValidCompanyName(companyName)) {
      return res.status(400).json({ success: false, message: "Please enter a valid company or organization name." });
    }

    if (!isValidLocation(city)) {
      return res.status(400).json({ success: false, message: "Please enter a valid city name (e.g. Hyderabad, Bengaluru, Mumbai)." });
    }

    const regId = `ETM-REG-${Date.now().toString().slice(-6)}-${Math.floor(1000 + Math.random() * 9000)}`;
    const fullName = `${firstName} ${lastName}`.trim();
    const effectiveEventSlug = eventSlug || eventId;
    const tracksStr = Array.isArray(interestTracks) ? interestTracks.join(", ") : (interestTracks || "");

    if (pool) {
      await pool.query(
        `INSERT INTO registrations (
          id, name, first_name, last_name, email, phone, organization, designation,
          city, country, industry, linkedin_url, registration_category, participation_preference,
          interest_tracks, event_id, event_title, photo_url, payment_status, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Dropped (Step 1 Completed)', 'Incomplete', NOW())
        ON DUPLICATE KEY UPDATE
          name = VALUES(name), first_name = VALUES(first_name), last_name = VALUES(last_name),
          phone = VALUES(phone), organization = VALUES(organization), designation = VALUES(designation),
          city = VALUES(city), country = VALUES(country), industry = VALUES(industry),
          linkedin_url = VALUES(linkedin_url), registration_category = VALUES(registration_category),
          participation_preference = VALUES(participation_preference), interest_tracks = VALUES(interest_tracks),
          photo_url = COALESCE(VALUES(photo_url), photo_url);`,
        [
          regId, fullName, firstName, lastName, workEmail.trim(), contactNumber, companyName, designation,
          city || "N/A", country, industry || "Technology", linkedinUrl || "", category || "Executive Delegate",
          participationPreference || "In-Person Delegate", tracksStr, effectiveEventSlug, eventTitle, userPhoto
        ]
      );
    }

    return res.json({
      success: true,
      registrationId: regId,
      message: "Step 1 saved successfully."
    });
  } catch (err: any) {
    console.error("[API] Error in /api/registrations/start:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to save registration step 1." });
  }
});

// 2. PUT /api/registrations/:registrationId/pass - Step 2: Update Selected Pass
app.put("/api/registrations/:registrationId/pass", async (req, res) => {
  try {
    const { registrationId } = req.params;
    const { 
      passName, passPrice, paymentAmount, gstAmount, couponApplied,
      awardNomination, awardCategory, awardTeamCategory, awardNominationFee,
      teamAwardNomination, teamAwardCategory, teamAwardFee,
      orgAwardNomination, orgAwardCategory, orgAwardFee,
      attendingPoster,
      photo_url,
      photoUrl
    } = req.body;
    const userPhoto = photo_url || photoUrl || null;
    const lockedReg = await getRegistrationById(registrationId);
    if (lockedReg && isPaidOrConfirmed(lockedReg)) {
      return res.status(409).json({ success: false, message: "This registration is already confirmed and cannot be changed." });
    }
    const numPassPrice = Number(passPrice) || 0;
    const numPaymentAmount = Number(paymentAmount) || (numPassPrice > 0 ? Math.round(numPassPrice * 1.18) : 0);
    const numGstAmount = Number(gstAmount) || (numPaymentAmount - numPassPrice);

    if (pool && registrationId) {
      await pool.query(
        `UPDATE registrations SET 
          pass_name = ?, 
          pass_price = ?, 
          payment_amount = ?, 
          gst_amount = ?, 
          coupon_applied = COALESCE(?, coupon_applied),
          award_nomination = COALESCE(?, award_nomination),
          award_category = COALESCE(?, award_category),
          award_team_category = COALESCE(?, award_team_category),
          award_nomination_fee = COALESCE(?, award_nomination_fee),
          team_award_nomination = COALESCE(?, team_award_nomination),
          team_award_category = COALESCE(?, team_award_category),
          team_award_fee = COALESCE(?, team_award_fee),
          org_award_nomination = COALESCE(?, org_award_nomination),
          org_award_category = COALESCE(?, org_award_category),
          org_award_fee = COALESCE(?, org_award_fee),
          attending_poster = COALESCE(?, attending_poster),
          photo_url = COALESCE(?, photo_url),
          payment_status = CASE WHEN payment_status = 'Paid' THEN 'Paid' ELSE 'Dropped (Pass Selected)' END
        WHERE id = ?`,
        [
          passName || "Delegate Pass", numPassPrice, numPaymentAmount, numGstAmount, couponApplied || null,
          awardNomination || null, awardCategory || null, awardTeamCategory || null,
          (awardNominationFee !== undefined && awardNominationFee !== null && awardNominationFee !== "") ? Number(awardNominationFee) : null,
          teamAwardNomination || null, teamAwardCategory || null,
          (teamAwardFee !== undefined && teamAwardFee !== null && teamAwardFee !== "") ? Number(teamAwardFee) : null,
          orgAwardNomination || null, orgAwardCategory || null,
          (orgAwardFee !== undefined && orgAwardFee !== null && orgAwardFee !== "") ? Number(orgAwardFee) : null,
          attendingPoster || null,
          userPhoto,
          registrationId
        ]
      );
    }

    return res.json({ success: true, message: "Selected pass updated." });
  } catch (err: any) {
    console.error("[API] Error in /api/registrations/pass:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to update selected pass." });
  }
});

// Coupon checks: limited per IP so codes cannot be guessed by trying many
const couponRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many coupon attempts. Please try again after 15 minutes." },
});

// POST /api/coupons/validate - checks a code against the event's admin coupons (used by the register modal)
app.post("/api/coupons/validate", couponRateLimiter, async (req, res) => {
  try {
    const { eventId, code } = req.body || {};
    if (!String(code || "").trim()) return res.status(400).json({ success: false, message: "Please enter a coupon code." });
    const settings = await getEventPaymentSettings(eventId);
    const { coupon, message } = settings ? await validateEventCoupon(settings, code) : { coupon: null, message: "Invalid coupon code for this event." };
    if (!coupon) return res.json({ success: false, message });
    return res.json({
      success: true,
      coupon: { code: String(coupon.code).toUpperCase(), type: coupon.type === "percentage" ? "percentage" : "flat", value: Number(coupon.value) || 0 },
    });
  } catch (err: any) {
    console.error("[API] Error in /api/coupons/validate:", err);
    return res.status(500).json({ success: false, message: "Could not check the coupon code. Please try again." });
  }
});

// GET /api/admin/coupon-usage/:eventId - how many confirmed registrations used each coupon of an event
app.get("/api/admin/coupon-usage/:eventId", authenticateAdmin, requireRole(FULL_ADMIN_ROLES), async (req, res) => {
  try {
    const settings = await getEventPaymentSettings(req.params.eventId);
    const eventIds = Array.from(
      new Set([settings?.event_id, settings?.event_slug, req.params.eventId].map((x) => String(x || "").trim()).filter(Boolean))
    );
    const codes = parseEventCoupons(settings).map((c) => String(c.code).trim().toUpperCase());
    const usage: Record<string, number> = {};
    const users: Record<string, any[]> = {};
    for (const code of codes) {
      usage[code] = await countCouponUses(eventIds, code);
      users[code] = [];
    }
    // Everyone who applied each coupon (paid or not yet), newest first, so the admin sees who used it
    if (pool && codes.length > 0 && eventIds.length > 0) {
      const [rows]: any = await pool.query(
        `SELECT id, name, email, organization, pass_name, payment_status, status, payment_amount, discount_amount,
                UPPER(TRIM(coupon_applied)) AS code, created_at
           FROM registrations
          WHERE UPPER(TRIM(coupon_applied)) IN (?) AND event_id IN (?)
          ORDER BY created_at DESC
          LIMIT 1000`,
        [codes, eventIds]
      );
      for (const r of rows || []) {
        if (users[r.code]) users[r.code].push({ ...r, confirmed: isPaidOrConfirmed(r) });
      }
    }
    return res.json({ success: true, usage, users });
  } catch (err: any) {
    console.error("[API] Error in /api/admin/coupon-usage:", err);
    return res.status(500).json({ success: false, message: "Could not load coupon usage." });
  }
});

// 3. POST /api/registrations/calculate-payment - Step 3: Coupon & Tax Calculation
app.post("/api/registrations/calculate-payment", couponRateLimiter, async (req, res) => {
  try {
    const { basePrice = 0, couponCode, gstPct = 18, awardNominationFee = 0, teamAwardFee = 0, orgAwardFee = 0, eventId } = req.body;
    const numBase = Number(basePrice) || 0;
    const numAwardFee = (Number(awardNominationFee) || 0) + (Number(teamAwardFee) || 0) + (Number(orgAwardFee) || 0);
    const totalBase = numBase + numAwardFee;
    const numGstPct = Number(gstPct) || 18;

    // Only the event's own admin coupons give a discount
    let discountAmount = 0;
    let coupon: any = null;
    let couponMessage = "";
    const codeUpper = String(couponCode || "").trim().toUpperCase();
    if (codeUpper) {
      const settings = await getEventPaymentSettings(eventId);
      const result = settings ? await validateEventCoupon(settings, codeUpper) : { coupon: null, message: "Invalid coupon code for this event." };
      coupon = result.coupon;
      couponMessage = result.message;
      if (coupon) discountAmount = couponAmount(coupon, totalBase);
    }

    const discountedBase = Math.max(0, totalBase - discountAmount);
    const gstAmount = Math.round((discountedBase * numGstPct) / 100);
    const finalAmount = discountedBase + gstAmount;

    return res.json({
      success: true,
      basePrice: numBase,
      awardNominationFee: numAwardFee,
      totalBase,
      discountAmount,
      discountedBase,
      gstPct: numGstPct,
      gstAmount,
      finalAmount,
      couponApplied: discountAmount > 0 ? codeUpper : null,
      coupon: coupon ? { code: String(coupon.code).toUpperCase(), type: coupon.type === "percentage" ? "percentage" : "flat", value: Number(coupon.value) || 0 } : null,
      message: codeUpper && !coupon ? couponMessage : undefined,
    });
  } catch (err: any) {
    console.error("[API] Error in /api/registrations/calculate-payment:", err);
    return res.status(500).json({ success: false, message: err.message || "Calculation error." });
  }
});

// 4. GET /api/registrations/:registrationId - Fetch registration details for success ticket
app.get("/api/registrations/:registrationId", async (req, res) => {
  try {
    const { registrationId } = req.params;
    if (pool && registrationId) {
      const [rows]: any = await pool.query("SELECT * FROM registrations WHERE id = ? LIMIT 1", [registrationId]);
      if (rows && rows.length > 0) {
        const reg = { ...rows[0] };
        // Check event payment setting for invoice visibility
        try {
          const [payRows]: any = await pool.query(
            "SELECT show_invoice_to_user FROM event_payment_settings WHERE event_id = ? OR event_slug = ? LIMIT 1",
            [reg.event_id, reg.event_id]
          );
          if (payRows && payRows.length > 0 && payRows[0].show_invoice_to_user !== undefined) {
            reg.show_invoice_to_user = Number(payRows[0].show_invoice_to_user);
          } else {
            reg.show_invoice_to_user = 1;
          }
        } catch (_) {
          reg.show_invoice_to_user = 1;
        }

        // Global admin toggle for invoice visibility
        try {
          const [globRows]: any = await pool.query(
            "SELECT setting_value FROM website_settings WHERE setting_key = 'global_invoice_visibility' LIMIT 1"
          );
          if (globRows && globRows.length > 0) {
            reg.global_show_invoice = (globRows[0].setting_value === "hide" || globRows[0].setting_value === "0") ? 0 : 1;
          } else {
            reg.global_show_invoice = 1;
          }
        } catch (_) {
          reg.global_show_invoice = 1;
        }

        return res.json({ success: true, registration: toPublicRegistration(reg) });
      }
    }
    return res.status(404).json({ success: false, message: "Registration record not found." });
  } catch (err: any) {
    console.error("[API] Error fetching registration:", err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// GET /api/global-invoice-visibility - Check whether invoices are globally enabled/disabled for users
app.get("/api/global-invoice-visibility", async (req, res) => {
  try {
    if (pool) {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS website_settings (
          setting_key VARCHAR(100) PRIMARY KEY,
          setting_value LONGTEXT NOT NULL
        )
      `).catch(() => {});
      const [rows]: any = await pool.query(
        "SELECT setting_value FROM website_settings WHERE setting_key = 'global_invoice_visibility' LIMIT 1"
      );
      if (rows && rows.length > 0) {
        const val = rows[0].setting_value;
        const isVisible = val !== "hide" && val !== "0" && val !== 0;
        return res.json({ success: true, show_invoice: isVisible ? 1 : 0 });
      }
    }
    return res.json({ success: true, show_invoice: 1 });
  } catch (err: any) {
    return res.json({ success: true, show_invoice: 1 });
  }
});

// POST /api/admin/toggle-global-invoice - Admin global toggle for invoice visibility
app.post("/api/admin/toggle-global-invoice", authenticateAdmin, async (req, res) => {
  try {
    const { show_invoice } = req.body;
    let nextVal: string;
    if (show_invoice !== undefined) {
      nextVal = show_invoice === 0 || show_invoice === false || show_invoice === "0" || show_invoice === "hide" ? "hide" : "show";
    } else {
      if (pool) {
        const [rows]: any = await pool.query(
          "SELECT setting_value FROM website_settings WHERE setting_key = 'global_invoice_visibility' LIMIT 1"
        );
        const curr = rows && rows.length > 0 ? rows[0].setting_value : "show";
        nextVal = curr === "hide" ? "show" : "hide";
      } else {
        nextVal = "hide";
      }
    }

    if (pool) {
      await pool.query(
        "INSERT INTO website_settings (setting_key, setting_value) VALUES ('global_invoice_visibility', ?) ON DUPLICATE KEY UPDATE setting_value = ?",
        [nextVal, nextVal]
      );
    }
    const isVisible = nextVal === "show" ? 1 : 0;
    io.emit("global_invoice_visibility_updated", { show_invoice: isVisible });
    return res.json({ success: true, show_invoice: isVisible });
  } catch (err: any) {
    console.error("[API] Toggle Global Invoice Error:", err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// 4a. POST /api/registrations/complete-free - Finalize Free Pass Registration & Immediately Dispatch Confirmation Email
app.post("/api/registrations/complete-free", async (req, res) => {
  try {
    const {
      registrationId,
      passName = "Executive Delegate Pass",
      awardNomination = "No",
      awardCategory = "",
      awardTeamCategory = "",
      teamAwardNomination,
      teamAwardCategory,
      teamAwardFee,
      orgAwardNomination,
      orgAwardCategory,
      orgAwardFee,
      attendingPoster,
      couponApplied,
      eventId,
      eventTitle,
      photo_url,
      photoUrl,
    } = req.body;
    const userPhoto = photo_url || photoUrl || null;

    if (!registrationId) {
      return res.status(400).json({ success: false, message: "Registration ID is required." });
    }

    if (pool) {
      const existingReg = await getRegistrationById(registrationId);
      if (!existingReg) {
        return res.status(404).json({ success: false, message: "Registration not found." });
      }
      if (isPaidOrConfirmed(existingReg)) {
        return res.json({
          success: true,
          message: "This registration is already confirmed.",
          registrationId: existingReg.id,
          emailSent: false,
        });
      }
      const freeAllowed = await isFreeRegistrationAllowed(
        existingReg.event_id || eventId,
        passName || existingReg.pass_name,
        couponApplied || existingReg.coupon_applied
      );
      if (!freeAllowed) {
        console.warn(`[Security] Blocked complete-free on paid pass for registration ${registrationId}`);
        return res.status(400).json({ success: false, message: "This pass requires payment. Please complete the payment to confirm your registration." });
      }
    }

    let reg: any = null;
    if (pool) {
      await pool.query(
        `UPDATE registrations SET 
          payment_status = 'Approved (Free Pass)',
          status = 'Confirmed',
          pass_name = COALESCE(?, pass_name),
          payment_id = 'FREE-DELEGATE-PASS',
          payment_amount = 0,
          pass_price = 0,
          gst_amount = 0,
          coupon_applied = COALESCE(?, coupon_applied, 'Free Pass'),
          award_nomination = COALESCE(?, award_nomination),
          award_category = COALESCE(?, award_category),
          award_team_category = COALESCE(?, award_team_category),
          team_award_nomination = COALESCE(?, team_award_nomination),
          team_award_category = COALESCE(?, team_award_category),
          team_award_fee = COALESCE(?, team_award_fee, 0),
          org_award_nomination = COALESCE(?, org_award_nomination),
          org_award_category = COALESCE(?, org_award_category),
          org_award_fee = COALESCE(?, org_award_fee, 0),
          attending_poster = COALESCE(?, attending_poster),
          photo_url = COALESCE(?, photo_url)
        WHERE id = ?`,
        [
          passName,
          couponApplied || "Free Pass",
          awardNomination || null,
          awardCategory || null,
          awardTeamCategory || null,
          teamAwardNomination || null,
          teamAwardCategory || null,
          teamAwardFee ? Number(teamAwardFee) : 0,
          orgAwardNomination || null,
          orgAwardCategory || null,
          orgAwardFee ? Number(orgAwardFee) : 0,
          attendingPoster || null,
          userPhoto,
          registrationId
        ]
      );

      const [rows]: any = await pool.query("SELECT * FROM registrations WHERE id = ?", [registrationId]);
      if (rows && rows.length > 0) {
        reg = rows[0];
      }
    }

    if (!reg) {
      return res.status(404).json({ success: false, message: "Registration not found." });
    }

    // Automatically send confirmation email with QR code ticket & pass
    const emailSent = await sendRegistrationConfirmationEmail({
      registrationId: reg.id,
      firstName: reg.first_name || (reg.name ? reg.name.split(" ")[0] : "Delegate"),
      lastName: reg.last_name || "",
      fullName: reg.name,
      email: reg.email,
      phone: reg.phone || "N/A",
      organization: reg.organization || "Corporate Delegate",
      designation: reg.designation || "Executive Leader",
      city: reg.city || "Mumbai",
      country: reg.country || "India",
      registrationCategory: reg.pass_name || reg.registration_category || "Executive Delegate",
      registeringCity: reg.registering_city || reg.city || "Mumbai",
      referralSource: reg.referral_source || "Online Free Registration",
      eventId: reg.event_id || eventId,
      eventTitle: reg.event_title || eventTitle,
      paymentStatus: "Approved (Free Pass)",
      paymentId: "FREE-DELEGATE-PASS",
      paymentAmount: 0,
      passPrice: 0,
      gstAmount: 0,
      discountAmount: 0,
      awardNomination: reg.award_nomination || awardNomination || "No",
      awardCategory: reg.award_category || awardCategory || "",
      awardTeamCategory: reg.award_team_category || awardTeamCategory || "",
      couponApplied: reg.coupon_applied || couponApplied || "Free Pass",
      createdAt: reg.created_at,
    });

    if (io) {
      io.to(ADMIN_ROOM).emit("new_registration", {
        registration: reg,
        message: `🎉 Free Delegate pass confirmed for ${reg.name} (${reg.organization}) - ${reg.event_title || eventTitle}! Pass emailed automatically.`,
      });
      io.emit("event_payment_updated", {
        eventId: reg.event_id,
        registrationId: reg.id,
        paymentStatus: "Approved (Free Pass)",
      });
      io.to(ADMIN_ROOM).emit("admin_activity", {
        type: "free_registration_confirmed",
        id: reg.id,
        name: reg.name,
        email: reg.email,
        timestamp: new Date().toISOString(),
      });
    }

    return res.json({
      success: true,
      message: "🎉 Free registration confirmed! Pass and QR ticket emailed automatically.",
      registrationId: reg.id,
      emailSent,
    });
  } catch (err: any) {
    console.error("[API] Error in /api/registrations/complete-free:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to complete free registration." });
  }
});

// 4b. POST /api/registrations/free-draft - Auto-capture intermediate free registration drop-off steps
app.post("/api/registrations/free-draft", async (req, res) => {
  try {
    const {
      registrationId,
      step = 1,
      firstName = "",
      lastName = "",
      workEmail = "",
      contactNumber = "",
      designation = "",
      companyName = "",
      city = "",
      country = "India",
      industry = "",
      linkedinUrl = "",
      category = "Free Interest Delegate",
      participationPreference = "In-Person Delegate",
      interestTracks,
      reasonForAttending = "",
      eventId = "hr-recall-2k26",
      eventSlug,
      eventTitle = "HR RECALL 2K26",
      awardNomination,
      awardCategory,
      awardNominationFee,
      teamAwardNomination,
      teamAwardCategory,
      teamAwardFee,
      orgAwardNomination,
      orgAwardCategory,
      orgAwardFee,
      attendingPoster,
    } = req.body;

    const regId = registrationId || `ETM-FREE-${Date.now().toString().slice(-6)}-${Math.floor(1000 + Math.random() * 9000)}`;
    if (registrationId) {
      const lockedReg = await getRegistrationById(registrationId);
      if (lockedReg && isPaidOrConfirmed(lockedReg)) {
        return res.status(409).json({ success: false, message: "This registration is already confirmed and cannot be changed." });
      }
    }
    const fullName = `${firstName} ${lastName}`.trim() || firstName || "Interested Delegate";
    const effectiveEventSlug = eventSlug || eventId;
    const tracksStr = Array.isArray(interestTracks) ? interestTracks.join(", ") : (interestTracks || "");
    const dropStatus = step === 1 ? "Dropped (Free Step 1)" : step === 2 ? "Dropped (Free Step 2)" : "Dropped (Free Step 3)";

    if (pool) {
      const [existing]: any = await pool.query("SELECT id FROM registrations WHERE id = ? LIMIT 1", [regId]);
      if (existing && existing.length > 0) {
        await pool.query(
          `UPDATE registrations SET
            name = COALESCE(NULLIF(?, ''), name),
            first_name = COALESCE(NULLIF(?, ''), first_name),
            last_name = COALESCE(NULLIF(?, ''), last_name),
            email = COALESCE(NULLIF(?, ''), email),
            phone = COALESCE(NULLIF(?, ''), phone),
            organization = COALESCE(NULLIF(?, ''), organization),
            designation = COALESCE(NULLIF(?, ''), designation),
            city = COALESCE(NULLIF(?, ''), city),
            country = COALESCE(NULLIF(?, ''), country),
            industry = COALESCE(NULLIF(?, ''), industry),
            linkedin_url = COALESCE(NULLIF(?, ''), linkedin_url),
            registration_category = COALESCE(NULLIF(?, ''), registration_category),
            participation_preference = COALESCE(NULLIF(?, ''), participation_preference),
            interest_tracks = COALESCE(NULLIF(?, ''), interest_tracks),
            coupon_applied = COALESCE(NULLIF(?, ''), coupon_applied),
            award_nomination = COALESCE(?, award_nomination),
            award_category = COALESCE(?, award_category),
            award_nomination_fee = COALESCE(?, award_nomination_fee),
            team_award_nomination = COALESCE(?, team_award_nomination),
            team_award_category = COALESCE(?, team_award_category),
            team_award_fee = COALESCE(?, team_award_fee),
            org_award_nomination = COALESCE(?, org_award_nomination),
            org_award_category = COALESCE(?, org_award_category),
            org_award_fee = COALESCE(?, org_award_fee),
            attending_poster = COALESCE(?, attending_poster),
            payment_status = CASE WHEN payment_status = 'Approved (Free Pass)' OR payment_status = 'Pending Approval' THEN payment_status ELSE ? END
          WHERE id = ?`,
          [
            fullName, firstName, lastName, workEmail.trim(), contactNumber, companyName, designation,
            city, country, industry, linkedinUrl, category, participationPreference, tracksStr,
            reasonForAttending ? `Motivation: ${reasonForAttending}` : null,
            awardNomination || null, awardCategory || null, (awardNominationFee !== undefined && awardNominationFee !== null && awardNominationFee !== "") ? Number(awardNominationFee) : null,
            teamAwardNomination || null, teamAwardCategory || null, (teamAwardFee !== undefined && teamAwardFee !== null && teamAwardFee !== "") ? Number(teamAwardFee) : null,
            orgAwardNomination || null, orgAwardCategory || null, (orgAwardFee !== undefined && orgAwardFee !== null && orgAwardFee !== "") ? Number(orgAwardFee) : null,
            attendingPoster || null,
            dropStatus, regId
          ]
        );
      } else {
        await pool.query(
          `INSERT INTO registrations (
            id, name, first_name, last_name, email, phone, organization, designation,
            city, country, industry, linkedin_url, registration_category, participation_preference,
            interest_tracks, pass_name, event_id, event_title, payment_status, status, payment_amount, coupon_applied,
            award_nomination, award_category, award_nomination_fee,
            team_award_nomination, team_award_category, team_award_fee,
            org_award_nomination, org_award_category, org_award_fee,
            attending_poster, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Complimentary Pass (Draft)', ?, ?, ?, 'Incomplete', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
          [
            regId, fullName, firstName, lastName, (workEmail || "draft@etmedia.in").trim(), contactNumber || "N/A", companyName || "N/A", designation || "N/A",
            city || "N/A", country, industry || "Technology", linkedinUrl || "", category,
            participationPreference, tracksStr, effectiveEventSlug, eventTitle, dropStatus,
            reasonForAttending ? `Motivation: ${reasonForAttending}` : "Free Draft",
            awardNomination || null, awardCategory || null, (awardNominationFee !== undefined && awardNominationFee !== null && awardNominationFee !== "") ? Number(awardNominationFee) : null,
            teamAwardNomination || null, teamAwardCategory || null, (teamAwardFee !== undefined && teamAwardFee !== null && teamAwardFee !== "") ? Number(teamAwardFee) : null,
            orgAwardNomination || null, orgAwardCategory || null, (orgAwardFee !== undefined && orgAwardFee !== null && orgAwardFee !== "") ? Number(orgAwardFee) : null,
            attendingPoster || null
          ]
        );
      }
    }

    return res.json({ success: true, registrationId: regId });
  } catch (err: any) {
    console.error("[API] Error in /api/registrations/free-draft:", err);
    return res.json({ success: true, registrationId: req.body.registrationId || `ETM-FREE-${Date.now()}` });
  }
});

// 5. POST /api/registrations/free-start - Submit Free Delegate Interest Application (Pending Admin Approval)
app.post("/api/registrations/free-start", async (req, res) => {
  try {
    const {
      registrationId,
      firstName,
      lastName,
      workEmail,
      contactNumber,
      designation,
      companyName,
      city,
      country = "India",
      industry,
      linkedinUrl,
      category = "Free Interest Delegate",
      participationPreference = "In-Person Delegate",
      interestTracks,
      reasonForAttending,
      eventId = "hr-recall-2k26",
      eventSlug,
      eventTitle = "HR RECALL 2K26",
      awardNomination = "No",
      awardCategory = "",
      awardNominationFee = 0,
      teamAwardNomination = "No",
      teamAwardCategory = "",
      teamAwardFee = 0,
      orgAwardNomination = "No",
      orgAwardCategory = "",
      orgAwardFee = 0,
      attendingPoster = "",
      photo_url,
      photoUrl,
    } = req.body;
    const userPhoto = photo_url || photoUrl || null;

    if (!workEmail || !firstName || !lastName || !contactNumber || !companyName || !designation || !city) {
      return res.status(400).json({ success: false, message: "Please fill in all mandatory personal and organization details." });
    }

    if (!isValidEmail(workEmail)) {
      return res.status(400).json({ success: false, message: "Please provide a valid official work email address." });
    }

    if (!isValidPhone(contactNumber)) {
      return res.status(400).json({ success: false, message: "Please provide a valid 10-digit contact mobile number." });
    }

    if (!isValidName(firstName) || !isValidName(lastName)) {
      return res.status(400).json({ success: false, message: "Please provide valid First and Last names containing alphabets." });
    }

    if (!isValidDesignation(designation)) {
      return res.status(400).json({ success: false, message: "Please enter a valid job designation (e.g. Chief Human Resources Officer, VP, Director)." });
    }

    if (!isValidCompanyName(companyName)) {
      return res.status(400).json({ success: false, message: "Please enter a valid company or organization name." });
    }

    if (!isValidLocation(city)) {
      return res.status(400).json({ success: false, message: "Please enter a valid city name (e.g. Hyderabad, Bengaluru, Mumbai)." });
    }

    const regId = registrationId || `ETM-FREE-${Date.now().toString().slice(-6)}-${Math.floor(1000 + Math.random() * 9000)}`;
    if (registrationId) {
      const lockedReg = await getRegistrationById(registrationId);
      if (lockedReg && isPaidOrConfirmed(lockedReg)) {
        return res.status(409).json({ success: false, message: "This registration is already confirmed and cannot be changed." });
      }
    }
    const fullName = `${firstName} ${lastName}`.trim();
    const effectiveEventSlug = eventSlug || eventId;
    const tracksStr = Array.isArray(interestTracks) ? interestTracks.join(", ") : (interestTracks || "");

    const newRegistration = {
      id: regId,
      name: fullName,
      first_name: firstName,
      last_name: lastName,
      email: workEmail.trim(),
      phone: contactNumber,
      organization: companyName,
      designation,
      city: city || "N/A",
      country,
      industry: industry || "Technology",
      linkedin_url: linkedinUrl || "",
      registration_category: category,
      participation_preference: participationPreference,
      interest_tracks: tracksStr,
      pass_name: "Complimentary Pass (Pending Approval)",
      event_id: effectiveEventSlug,
      event_title: eventTitle,
      photo_url: userPhoto,
      payment_status: "Pending Approval",
      payment_amount: 0,
      coupon_applied: reasonForAttending ? `Motivation: ${reasonForAttending}` : "Free Application",
      award_nomination: awardNomination || "No",
      award_category: awardCategory || null,
      award_nomination_fee: Number(awardNominationFee) || 0,
      team_award_nomination: teamAwardNomination || "No",
      team_award_category: teamAwardCategory || null,
      team_award_fee: Number(teamAwardFee) || 0,
      org_award_nomination: orgAwardNomination || "No",
      org_award_category: orgAwardCategory || null,
      org_award_fee: Number(orgAwardFee) || 0,
      attending_poster: attendingPoster || null,
      created_at: new Date().toISOString(),
    };

    if (pool) {
      await pool.query(
        `INSERT INTO registrations (
          id, name, first_name, last_name, email, phone, organization, designation,
          city, country, industry, linkedin_url, registration_category, participation_preference,
          interest_tracks, pass_name, event_id, event_title, photo_url, payment_status, status, payment_amount, coupon_applied,
          award_nomination, award_category, award_nomination_fee,
          team_award_nomination, team_award_category, team_award_fee,
          org_award_nomination, org_award_category, org_award_fee,
          attending_poster, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending Approval', 'Pending', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
        ON DUPLICATE KEY UPDATE
          name = VALUES(name), first_name = VALUES(first_name), last_name = VALUES(last_name),
          phone = VALUES(phone), organization = VALUES(organization), designation = VALUES(designation),
          city = VALUES(city), country = VALUES(country), industry = VALUES(industry),
          linkedin_url = VALUES(linkedin_url), registration_category = VALUES(registration_category),
          participation_preference = VALUES(participation_preference), interest_tracks = VALUES(interest_tracks),
          pass_name = VALUES(pass_name), payment_status = 'Pending Approval', status = 'Pending',
          coupon_applied = VALUES(coupon_applied),
          award_nomination = VALUES(award_nomination),
          award_category = VALUES(award_category),
          award_nomination_fee = VALUES(award_nomination_fee),
          team_award_nomination = VALUES(team_award_nomination),
          team_award_category = VALUES(team_award_category),
          team_award_fee = VALUES(team_award_fee),
          org_award_nomination = VALUES(org_award_nomination),
          org_award_category = VALUES(org_award_category),
          org_award_fee = VALUES(org_award_fee),
          attending_poster = VALUES(attending_poster),
          photo_url = COALESCE(VALUES(photo_url), photo_url);`,
        [
          regId, fullName, firstName, lastName, workEmail.trim(), contactNumber, companyName, designation,
          city || "N/A", country, industry || "Technology", linkedinUrl || "", category,
          participationPreference, tracksStr, "Complimentary Pass (Pending Approval)", effectiveEventSlug, eventTitle,
          userPhoto,
          reasonForAttending ? `Motivation: ${reasonForAttending}` : "Free Application",
          awardNomination || "No", awardCategory || null, Number(awardNominationFee) || 0,
          teamAwardNomination || "No", teamAwardCategory || null, Number(teamAwardFee) || 0,
          orgAwardNomination || "No", orgAwardCategory || null, Number(orgAwardFee) || 0,
          attendingPoster || null
        ]
      );
    }

    // Realtime broadcast to Admin Dashboard
    if (io) {
      io.to(ADMIN_ROOM).emit("new_registration", {
        registration: newRegistration,
        message: `📋 New Free Delegate Application received from ${fullName} (${companyName}) for ${eventTitle}! Status: Pending Approval.`,
      });
    }

    // Automated Email Notifications (Applicant Receipt + Admin Team Alert)
    sendFreeApplicationNotificationEmails({
      registrationId: regId,
      fullName,
      firstName,
      lastName,
      email: workEmail.trim(),
      phone: contactNumber,
      organization: companyName,
      designation,
      city: city || "N/A",
      country,
      industry: industry || "Technology",
      linkedinUrl: linkedinUrl || "",
      category,
      eventTitle,
      eventId: effectiveEventSlug || eventId,
      reasonForAttending,
      awardNomination: awardNomination || "No",
      awardCategory: awardCategory || "",
      awardNominationFee: Number(awardNominationFee) || 0,
      teamAwardNomination: teamAwardNomination || "No",
      teamAwardCategory: teamAwardCategory || "",
      teamAwardFee: Number(teamAwardFee) || 0,
      orgAwardNomination: orgAwardNomination || "No",
      orgAwardCategory: orgAwardCategory || "",
      orgAwardFee: Number(orgAwardFee) || 0,
      attendingPoster: attendingPoster || "",
    }).catch((emailErr) => {
      console.error("[API] Background free application email error:", emailErr);
    });

    return res.json({
      success: true,
      registrationId: regId,
      message: "Free delegate registration application submitted for admin approval.",
    });
  } catch (err: any) {
    console.error("[API] Error in /api/registrations/free-start:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to submit free delegate application." });
  }
});

// Admin Approve Free Registration & Send Ticket Pass
app.post("/api/admin/registrations/:id/approve", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    let reg: any = null;
    if (pool) {
      const [rows]: any = await pool.query("SELECT * FROM registrations WHERE id = ?", [id]);
      if (rows && rows.length > 0) {
        reg = rows[0];
      }
    }
    if (!reg) {
      return res.status(404).json({ success: false, message: "Registration record not found." });
    }

    if (pool) {
      await pool.query("UPDATE registrations SET payment_status = 'Approved (Free Pass)', pass_name = 'Complimentary VIP Pass' WHERE id = ?", [id]);
    }

    // Send confirmation email with QR Ticket Pass
    const emailSent = await sendRegistrationConfirmationEmail({
      registrationId: reg.id,
      firstName: reg.first_name || reg.name.split(" ")[0],
      lastName: reg.last_name || "",
      fullName: reg.name,
      email: reg.email,
      phone: reg.phone,
      organization: reg.organization,
      designation: reg.designation,
      city: reg.city,
      country: reg.country || "India",
      registrationCategory: reg.registration_category || "Free Approved Delegate",
      registeringCity: reg.registering_city || reg.city || "Mumbai",
      referralSource: "Admin Approved",
      eventId: reg.event_id,
      eventTitle: reg.event_title,
      paymentStatus: "Approved (Free Pass)",
      paymentId: "ADMIN-APPROVED-FREE",
      paymentAmount: 0,
      couponApplied: reg.coupon_applied || "Admin Approved",
      createdAt: reg.created_at,
    });

    return res.json({
      success: true,
      message: `✅ Approved application for ${reg.name}! Confirmation email & ticket pass sent to ${reg.email}.`,
      emailSent,
    });
  } catch (err: any) {
    console.error("[API] Error approving registration:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to approve registration." });
  }
});

// Admin Reject Free Registration Application
app.post("/api/admin/registrations/:id/reject", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    if (pool) {
      await pool.query("UPDATE registrations SET payment_status = 'Rejected' WHERE id = ?", [id]);
    }
    return res.json({ success: true, message: "Application marked as Rejected." });
  } catch (err: any) {
    console.error("[API] Error rejecting registration:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to reject application." });
  }
});

// Admin Bulk Grant Free Pass & Automatically Send Ticket Emails to All Selected Delegates
app.post("/api/admin/registrations/bulk-grant-free", authenticateAdmin, async (req, res) => {
  const { ids, category } = req.body;
  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ success: false, message: "Please select at least one delegate." });
  }

  try {
    let records: any[] = [];
    if (pool) {
      const placeholders = ids.map(() => "?").join(",");
      const [rows]: any = await pool.query(`SELECT * FROM registrations WHERE id IN (${placeholders})`, ids);
      if (rows && rows.length > 0) {
        records = rows;
      }
    }

    if (records.length === 0) {
      return res.status(404).json({ success: false, message: "No matching delegate records found." });
    }

    const passCategory = category || "Complimentary VIP Pass";

    // Update status in MySQL database
    if (pool) {
      const placeholders = ids.map(() => "?").join(",");
      await pool.query(
        `UPDATE registrations SET payment_status = 'Approved (Free Pass)', registration_category = ?, pass_name = ?, payment_id = 'ADMIN-BULK-FREE-GRANT' WHERE id IN (${placeholders})`,
        [passCategory, passCategory, ...ids]
      );
    }

    // Send confirmation emails with QR code tickets to each selected delegate
    const emailPromises = records.map((reg) =>
      sendRegistrationConfirmationEmail({
        registrationId: reg.id,
        firstName: reg.first_name || (reg.name ? reg.name.split(" ")[0] : "Delegate"),
        lastName: reg.last_name || "",
        fullName: reg.name,
        email: reg.email,
        phone: reg.phone || "N/A",
        organization: reg.organization || "Corporate Delegate",
        designation: reg.designation || "Executive Leader",
        city: reg.city || "Mumbai",
        country: reg.country || "India",
        registrationCategory: passCategory,
        registeringCity: reg.registering_city || reg.city || "Mumbai",
        referralSource: "Admin Bulk Free Pass Grant",
        eventId: reg.event_id,
        eventTitle: reg.event_title,
        paymentStatus: "Approved (Free Pass)",
        paymentId: "ADMIN-BULK-FREE-GRANT",
        paymentAmount: 0,
        couponApplied: "Admin Free Pass",
        createdAt: reg.created_at,
      }).catch((err) => {
        console.error(`[Nodemailer] Bulk email failed for ${reg.email}:`, err.message);
        return { success: false };
      })
    );

    const emailResults = await Promise.allSettled(emailPromises);
    const sentCount = emailResults.filter((r) => r.status === "fulfilled").length;

    // Emit live socket event for real-time dashboard updates
    if (io) {
      io.to(ADMIN_ROOM).emit("admin_activity", {
        type: "bulk_free_pass_granted",
        count: records.length,
        timestamp: new Date().toISOString(),
      });
    }

    return res.json({
      success: true,
      count: records.length,
      sentEmailsCount: sentCount,
      message: `🎉 Free Passes granted to ${records.length} delegates and confirmation ticket emails dispatched!`,
    });
  } catch (err: any) {
    console.error("[API] Error in bulk free pass grant:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to grant bulk free passes." });
  }
});

// Admin Bulk Import Offline Delegates from Excel
app.post("/api/admin/registrations/bulk-import-offline", authenticateAdmin, async (req, res) => {
  const { delegates, sendEmails = false, defaultEventId, defaultEventTitle, defaultCategory } = req.body;
  if (!Array.isArray(delegates) || delegates.length === 0) {
    return res.status(400).json({ success: false, message: "No delegates provided for import." });
  }

  try {
    const insertedDelegates: any[] = [];
    const timestamp = Date.now();

    for (let i = 0; i < delegates.length; i++) {
      const d = delegates[i];
      if (!d.name && !d.email) continue;

      const fullName = (d.name || `${d.first_name || ""} ${d.last_name || ""}`).trim();
      const email = (d.email || d.work_email || "").trim();
      if (!email) continue;

      const firstName = d.first_name || (fullName.split(" ")[0] || "Delegate");
      const lastName = d.last_name || (fullName.split(" ").slice(1).join(" ") || "");
      const phone = d.phone || d.mobile || d.contact_number || "N/A";
      const organization = d.organization || d.company || d.company_name || "Corporate Enterprise";
      const designation = d.designation || d.title || d.role || "Executive Delegate";
      const city = d.city || "Pan-India";
      const country = d.country || "India";
      const eventId = d.event_id || d.eventSlug || defaultEventId || "cfo-leadership-summit";
      const eventTitle = d.event_title || defaultEventTitle || "India CFO Leadership Summit 2026";
      const passCategory = d.registration_category || d.pass_name || defaultCategory || "Complimentary VIP Pass";
      const paymentStatus = d.payment_status || "Approved (Free Pass)";
      const paymentAmount = Number(d.payment_amount) || 0;
      const paymentId = d.payment_id || `OFFLINE-EXCEL-${timestamp}-${i + 1}`;
      const regId = `ETM-OFF-${timestamp.toString().slice(-6)}-${Math.floor(1000 + Math.random() * 9000)}`;

      if (pool) {
        await pool.query(
          `INSERT INTO registrations (
            id, name, first_name, last_name, email, phone, organization, designation,
            city, country, registration_category, pass_name, event_id, event_title,
            payment_status, status, payment_amount, payment_id, referral_source, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Confirmed', ?, ?, 'Offline Excel Import', NOW())
          ON DUPLICATE KEY UPDATE
            name = VALUES(name), first_name = VALUES(first_name), last_name = VALUES(last_name),
            phone = VALUES(phone), organization = VALUES(organization), designation = VALUES(designation),
            city = VALUES(city), country = VALUES(country), registration_category = VALUES(registration_category),
            pass_name = VALUES(pass_name), event_id = VALUES(event_id), event_title = VALUES(event_title),
            payment_status = VALUES(payment_status), status = 'Confirmed', referral_source = 'Offline Excel Import';`,
          [
            regId, fullName, firstName, lastName, email, phone, organization, designation,
            city, country, passCategory, passCategory, eventId, eventTitle,
            paymentStatus, paymentAmount, paymentId
          ]
        );
      }

      insertedDelegates.push({
        registrationId: regId,
        firstName,
        lastName,
        fullName,
        email,
        phone,
        organization,
        designation,
        city,
        country,
        registrationCategory: passCategory,
        registeringCity: city,
        referralSource: "Offline Excel Import",
        eventId,
        eventTitle,
        paymentStatus,
        paymentId,
        paymentAmount,
        createdAt: new Date().toISOString(),
      });
    }

    if (insertedDelegates.length === 0) {
      return res.status(400).json({ success: false, message: "No valid delegate records could be imported." });
    }

    let sentCount = 0;
    if (sendEmails) {
      const emailPromises = insertedDelegates.map((reg) =>
        sendRegistrationConfirmationEmail(reg).catch((err) => {
          console.error(`[Nodemailer] Offline import email failed for ${reg.email}:`, err.message);
          return { success: false };
        })
      );
      const emailResults = await Promise.allSettled(emailPromises);
      sentCount = emailResults.filter((r) => r.status === "fulfilled").length;
    }

    if (io) {
      io.to(ADMIN_ROOM).emit("admin_activity", {
        type: "offline_delegates_imported",
        count: insertedDelegates.length,
        timestamp: new Date().toISOString(),
      });
    }

    return res.json({
      success: true,
      count: insertedDelegates.length,
      sentEmailsCount: sentCount,
      message: `🎉 Successfully imported ${insertedDelegates.length} offline delegates!${sendEmails ? ` Sent ${sentCount} QR ticket emails.` : ""}`,
    });
  } catch (err: any) {
    console.error("[API] Error in bulk offline import:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to import offline delegates." });
  }
});

// ==========================================
// SECURE ADMIN GATE CHECK-IN & ATTENDANCE APIS
// ==========================================

// 1. Admin Scan QR Code or Pass ID for Event Check-In
app.post("/api/admin/checkin/scan", authenticateAdmin, async (req, res) => {
  const { identifier, eventId } = req.body;
  if (!identifier || typeof identifier !== "string" || !identifier.trim()) {
    return res.status(400).json({ success: false, message: "Please provide a valid QR code or Pass ID." });
  }

  try {
    let cleanId = identifier.trim();
    // Support scanning raw URL or ID: e.g. https://www.executivetalksmedia.in/verify-pass/ETM-REG-12345
    const urlMatch = cleanId.match(/verify-pass\/([^/?#]+)/i) || cleanId.match(/verify\/([^/?#]+)/i);
    if (urlMatch) {
      cleanId = decodeURIComponent(urlMatch[1]).trim();
    }
    // Clean token prefixes e.g. ETM-GATE:ETM-REG-12345 or ETM-PASS#...
    cleanId = cleanId.replace(/^ETM-GATE[-:]/i, "").replace(/^ETM-PASS[-:#]/i, "").trim();

    if (!pool) {
      return res.status(500).json({ success: false, message: "Database connection unavailable." });
    }

    // A. Check in registrations table
    let [rows]: any = await pool.query(
      "SELECT * FROM registrations WHERE id = ? OR razorpay_order_id = ? OR payment_id = ? LIMIT 1",
      [cleanId, cleanId, cleanId]
    );

    let isDelegateTable = false;

    // B. Fallback: Check in corporate delegate_registrations table
    if (!rows || rows.length === 0) {
      const [delRows]: any = await pool.query(
        "SELECT * FROM delegate_registrations WHERE id = ? LIMIT 1",
        [cleanId]
      );
      if (delRows && delRows.length > 0) {
        rows = delRows;
        isDelegateTable = true;
      }
    }

    if (!rows || rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: `❌ Pass ID "${cleanId}" not recognized or not found in registration database.`,
        scannedId: cleanId,
      });
    }

    const reg = rows[0];
    const delegateName = reg.name || reg.full_name || "Delegate";
    const checkinStatus = reg.checkin_status || "Absent";
    const printCount = Number(reg.print_count || 0);

    // Prevent duplicate check-in
    if (checkinStatus.toLowerCase() === "present" || reg.checked_in_at) {
      return res.json({
        success: false,
        alreadyCheckedIn: true,
        message: `⚠️ Attendee "${delegateName}" is ALREADY checked-in!`,
        delegate: {
          ...reg,
          print_count: printCount,
          is_reprint: printCount > 0,
        },
        print_count: printCount,
        is_reprint: printCount > 0,
        checkedInAt: reg.checked_in_at,
        checkedInBy: reg.checked_in_by || "Reception Desk",
      });
    }

    const adminUser = (req as any).admin;
    const checkedInBy = adminUser?.name || adminUser?.email || "Event Gate Staff";
    const now = new Date();

    if (isDelegateTable) {
      await pool.query(
        "UPDATE delegate_registrations SET checkin_status = 'Present', checked_in_at = NOW(), checked_in_by = ? WHERE id = ?",
        [checkedInBy, reg.id]
      );
    } else {
      await pool.query(
        "UPDATE registrations SET checkin_status = 'Present', checked_in_at = NOW(), checked_in_by = ? WHERE id = ?",
        [checkedInBy, reg.id]
      );
    }

    reg.checkin_status = "Present";
    reg.checked_in_at = now.toISOString();
    reg.checked_in_by = checkedInBy;

    // Broadcast live check-in event to all connected admin dashboards & scanners
    if (io) {
      io.to(ADMIN_ROOM).emit("admin_activity", {
        type: "delegate_checked_in",
        regId: reg.id,
        name: delegateName,
        eventTitle: reg.event_title || reg.event_id || "Executive Talks Summit",
        category: reg.pass_name || reg.registration_category || "Delegate",
        checkedInBy,
        timestamp: now.toISOString(),
      });
    }

    return res.json({
      success: true,
      message: `✅ Admission Approved: Welcome ${delegateName}!`,
      delegate: {
        ...reg,
        print_count: printCount,
        is_reprint: printCount > 0,
      },
      print_count: printCount,
      is_reprint: printCount > 0,
      checkedInAt: reg.checked_in_at,
      checkedInBy,
    });
  } catch (err: any) {
    console.error("[API] Check-in Scan Error:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to process gate check-in." });
  }
});

// 1b. Record Badge Slip Print / Increment Reprint Count
app.post("/api/admin/checkin/record-print", authenticateAdmin, async (req, res) => {
  const { regId, passId } = req.body;
  const targetId = String(regId || passId || "").trim();
  if (!targetId) {
    return res.status(400).json({ success: false, message: "Registration or Pass ID is required." });
  }

  try {
    if (!pool) {
      return res.status(500).json({ success: false, message: "Database connection unavailable." });
    }

    // Try updating registrations first
    const [regResult]: any = await pool.query(
      "UPDATE registrations SET print_count = COALESCE(print_count, 0) + 1, printed_at = NOW() WHERE id = ? OR razorpay_order_id = ? OR payment_id = ?",
      [targetId, targetId, targetId]
    );

    let updatedCount = 1;
    let delegateName = "Attendee";

    if (regResult.affectedRows > 0) {
      const [rows]: any = await pool.query(
        "SELECT id, name, print_count, printed_at FROM registrations WHERE id = ? OR razorpay_order_id = ? OR payment_id = ? LIMIT 1",
        [targetId, targetId, targetId]
      );
      if (rows && rows.length > 0) {
        updatedCount = Number(rows[0].print_count || 1);
        delegateName = rows[0].name || "Attendee";
      }
    } else {
      // Try delegate_registrations
      const [delResult]: any = await pool.query(
        "UPDATE delegate_registrations SET print_count = COALESCE(print_count, 0) + 1, printed_at = NOW() WHERE id = ?",
        [targetId]
      );
      if (delResult.affectedRows > 0) {
        const [delRows]: any = await pool.query(
          "SELECT id, full_name, print_count, printed_at FROM delegate_registrations WHERE id = ? LIMIT 1",
          [targetId]
        );
        if (delRows && delRows.length > 0) {
          updatedCount = Number(delRows[0].print_count || 1);
          delegateName = delRows[0].full_name || "Delegate";
        }
      }
    }

    const isReprint = updatedCount > 1;

    // Broadcast print activity
    if (io) {
      io.to(ADMIN_ROOM).emit("admin_activity", {
        type: isReprint ? "badge_reprinted" : "badge_printed",
        regId: targetId,
        name: delegateName,
        printCount: updatedCount,
        isReprint,
        timestamp: new Date().toISOString(),
      });
    }

    return res.json({
      success: true,
      regId: targetId,
      print_count: updatedCount,
      is_reprint: isReprint,
      printed_at: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error("[API] Record Print Error:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to record badge print." });
  }
});

// 2. Undo Attendee Check-In (Revert to Absent)
app.post("/api/admin/checkin/undo", authenticateAdmin, async (req, res) => {
  const { regId } = req.body;
  if (!regId) {
    return res.status(400).json({ success: false, message: "Registration ID is required to undo check-in." });
  }

  try {
    if (pool) {
      await pool.query(
        "UPDATE registrations SET checkin_status = 'Absent', checked_in_at = NULL, checked_in_by = NULL WHERE id = ?",
        [regId]
      );
      await pool.query(
        "UPDATE delegate_registrations SET checkin_status = 'Absent', checked_in_at = NULL, checked_in_by = NULL WHERE id = ?",
        [regId]
      );
    }

    if (io) {
      io.to(ADMIN_ROOM).emit("admin_activity", {
        type: "delegate_checkin_undone",
        regId,
        timestamp: new Date().toISOString(),
      });
    }

    return res.json({ success: true, message: `Check-in reverted for ${regId}.` });
  } catch (err: any) {
    console.error("[API] Check-in Undo Error:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to undo check-in." });
  }
});

// 3. Real-Time Gate Attendance Analytics & Statistics
app.get("/api/admin/checkin/stats", authenticateAdmin, async (req, res) => {
  try {
    const { eventId } = req.query;
    if (!pool) {
      return res.json({ success: true, total: 0, checkedIn: 0, absent: 0, recentCheckins: [] });
    }

    let filterSql = "";
    let params: any[] = [];
    if (eventId && eventId !== "all") {
      filterSql = "WHERE event_id = ?";
      params = [eventId];
    }

    const [totalRows]: any = await pool.query(
      `SELECT COUNT(*) as count FROM registrations ${filterSql}`,
      params
    );
    const total = totalRows[0]?.count || 0;

    const [checkedInRows]: any = await pool.query(
      `SELECT COUNT(*) as count FROM registrations ${filterSql ? filterSql + " AND" : "WHERE"} LOWER(checkin_status) = 'present'`,
      params
    );
    const checkedIn = checkedInRows[0]?.count || 0;
    const absent = Math.max(0, total - checkedIn);

    const [recentRows]: any = await pool.query(
      `SELECT id, name, email, phone, organization, designation, event_title, pass_name, registration_category, checkin_status, checked_in_at, checked_in_by, print_count, printed_at FROM registrations WHERE LOWER(checkin_status) = 'present' ORDER BY checked_in_at DESC LIMIT 20`
    );

    return res.json({
      success: true,
      total,
      checkedIn,
      absent,
      attendanceRate: total > 0 ? Math.round((checkedIn / total) * 100) : 0,
      recentCheckins: recentRows || [],
    });
  } catch (err: any) {
    console.error("[API] Attendance Stats Error:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to fetch attendance stats." });
  }
});

// 4. Manual Attendee Search for Gate Desk (Fallback when delegate phone battery is dead)
app.get("/api/admin/checkin/search", authenticateAdmin, async (req, res) => {
  try {
    const query = String(req.query.q || "").trim();
    if (!query) {
      return res.json({ success: true, delegates: [] });
    }

    if (!pool) {
      return res.json({ success: true, delegates: [] });
    }

    const likeQuery = `%${query}%`;
    const [rows]: any = await pool.query(
      `SELECT id, name, email, phone, organization, designation, event_title, pass_name, registration_category, checkin_status, checked_in_at, checked_in_by, payment_status, print_count, printed_at FROM registrations WHERE name LIKE ? OR email LIKE ? OR phone LIKE ? OR id LIKE ? OR organization LIKE ? ORDER BY created_at DESC LIMIT 15`,
      [likeQuery, likeQuery, likeQuery, likeQuery, likeQuery]
    );

    return res.json({ success: true, delegates: rows || [] });
  } catch (err: any) {
    console.error("[API] Gate Search Error:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to search delegates." });
  }
});

// ============================================================================
// E-CERTIFICATE DISPATCH & VERIFICATION SERVICES
// ============================================================================

// Cache Certificate Background Base64
let cachedCertBgDataUri: string = "";
function getCertificateBgDataUri(): string {
  if (cachedCertBgDataUri) return cachedCertBgDataUri;
  const candidatePaths = [
    path.join(__dirname, "../public/certificate-frame-bg.png"),
    path.resolve(process.cwd(), "public", "certificate-frame-bg.png"),
    path.resolve(process.cwd(), "backend", "public", "certificate-frame-bg.png"),
    path.resolve(process.cwd(), "../frontend/public", "certificate-frame-bg.png"),
  ];
  for (const p of candidatePaths) {
    if (fs.existsSync(p)) {
      try {
        const b64 = fs.readFileSync(p).toString("base64");
        cachedCertBgDataUri = `data:image/png;base64,${b64}`;
        return cachedCertBgDataUri;
      } catch (e) {
        console.error("[Certificate] Error reading frame bg at", p, e);
      }
    }
  }
  return "";
}

// Helper to resolve bundled font files for high-fidelity certificate rendering
function getCertificateFontFiles(): string[] {
  const fontNames = [
    "Cinzel-Bold.ttf",
    "Cinzel-Black.ttf",
    "Montserrat-Medium.ttf",
    "Montserrat-SemiBold.ttf",
    "Montserrat-Bold.ttf",
    "Montserrat-ExtraBold.ttf",
  ];

  const candidateDirs = [
    path.resolve(__dirname, "../fonts"),
    path.resolve(__dirname, "fonts"),
    path.resolve(process.cwd(), "fonts"),
    path.resolve(process.cwd(), "backend/fonts"),
    path.resolve(__dirname, "../../fonts"),
    path.resolve(process.cwd(), "dist/fonts"),
    path.resolve(process.cwd(), "backend/dist/fonts"),
  ];

  const found: string[] = [];
  for (const name of fontNames) {
    for (const dir of candidateDirs) {
      const candidatePath = path.join(dir, name);
      if (fs.existsSync(candidatePath) && !found.includes(candidatePath)) {
        found.push(candidatePath);
        break;
      }
    }
  }
  return found;
}

// Helper to generate HD PNG Certificate Buffer matching CertificatePage exactly
function generateCertificatePngBuffer(candidate: {
  name: string;
  organization?: string;
  eventTitle: string;
  eventDate?: string;
  eventVenue?: string;
  city?: string;
  certId: string;
}): Buffer | null {
  try {
    const bgDataUri = getCertificateBgDataUri();
    const displayTitle = candidate.eventTitle && candidate.eventTitle.trim() ? candidate.eventTitle.trim() : "Executive Leadership Summit 2026";
    const displayCandidate = candidate.name && candidate.name.trim() ? candidate.name.trim().toUpperCase() : "EXECUTIVE DELEGATE";
    const displayOrg = candidate.organization && candidate.organization.trim() ? candidate.organization.trim() : "";
    
    const venuePart = candidate.eventVenue || (candidate.city ? `${candidate.city}, India` : "Hyderabad, India");
    const datePart = candidate.eventDate || "22 October 2026";
    const formattedMeta = `${datePart} | ${venuePart}`;

    const titleFontSize = displayTitle.length > 55 ? 15.5 : displayTitle.length > 38 ? 17.5 : 20;
    const nameFontSize = displayCandidate.length > 32 ? 22 : displayCandidate.length > 20 ? 25 : 28;
    const orgFontSize = displayOrg.length > 45 ? 13 : displayOrg.length > 28 ? 15 : 17;

    const svg = `
<svg viewBox="0 0 1024 723" width="1024" height="723" xmlns="http://www.w3.org/2000/svg">
  ${bgDataUri ? `<image href="${bgDataUri}" x="0" y="0" width="1024" height="723" preserveAspectRatio="none" />` : ''}
  
  <text x="284" y="136" font-family="'Cinzel', Georgia, serif" font-weight="900" font-size="40" fill="#111827" letter-spacing="4">CERTIFICATE</text>
  <text x="285" y="171" font-family="'Montserrat', Arial, sans-serif" font-weight="700" font-size="18.5" fill="#1f2937" letter-spacing="3">OF APPRECIATION</text>
  
  <text x="285" y="226" font-family="'Montserrat', Arial, sans-serif" font-weight="800" font-size="${titleFontSize}" fill="#0f172a">${displayTitle}</text>
  <text x="285" y="252" font-family="'Montserrat', Arial, sans-serif" font-weight="600" font-size="13.5" fill="#475569">${formattedMeta}</text>
  
  <text x="285" y="344" font-family="'Montserrat', Arial, sans-serif" font-weight="800" font-size="17.5" fill="#0f172a">This certificate is Presented to</text>
  
  <text x="285" y="404" font-family="'Cinzel', Georgia, serif" font-weight="800" font-size="${nameFontSize}" fill="#0f172a" letter-spacing="1">${displayCandidate}</text>
  <line x1="285" y1="418" x2="775" y2="418" stroke="#c89e34" stroke-width="2.5" stroke-linecap="round" />
  
  ${displayOrg ? `<text x="285" y="446" font-family="'Montserrat', Arial, sans-serif" font-weight="700" font-size="${orgFontSize}" fill="#334155">${displayOrg}</text>` : ''}
  
  <text x="285" y="495" font-family="'Montserrat', Arial, sans-serif" font-weight="500" font-size="14" fill="#1e293b">In recognition of your valuable participation as an esteemed</text>
  <text x="285" y="521" font-family="'Montserrat', Arial, sans-serif" font-weight="500" font-size="14" fill="#1e293b">Delegate at the ${displayTitle}.</text>
  
  <g transform="translate(285, 580)">
    <rect x="0" y="0" width="230" height="26" rx="6" fill="#f8fafc" stroke="#e2e8f0" stroke-width="1" />
    <text x="12" y="17" font-family="'Montserrat', monospace, Arial, sans-serif" font-size="11" font-weight="800" fill="#475569">
      CERT NO: <tspan fill="#0f172a" font-weight="900">${candidate.certId}</tspan>
    </text>
  </g>
  
  <text x="285" y="635" font-family="'Montserrat', Arial, sans-serif" font-size="9" font-weight="600" fill="#94a3b8" letter-spacing="0.5">
    OFFICIAL ACCREDITED CREDENTIAL • VERIFIABLE AT EXECUTIVETALKSMEDIA.IN
  </text>
</svg>
`;

    const fontFiles = getCertificateFontFiles();
    const resvg = new Resvg(svg, {
      fitTo: { mode: "width", value: 1024 },
      font: {
        fontFiles,
        loadSystemFonts: true,
        defaultFontFamily: "Montserrat",
      },
    });
    return resvg.render().asPng();
  } catch (err) {
    console.error("[Certificate] Error generating HD PNG buffer:", err);
    return null;
  }
}

// Helper to generate rich E-Certificate HTML Email displaying the exact certificate artwork
function buildECertificateEmailHtml(candidate: {
  name: string;
  designation?: string;
  organization?: string;
  eventTitle: string;
  eventDate?: string;
  eventCity?: string;
  certId: string;
  certUrl: string;
}) {
  candidate = escapeHtmlFields(candidate as any) as any;
  const { name, organization, eventTitle, eventDate, eventCity, certId, certUrl } = candidate;

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Official Certificate of Appreciation — Executive Talks Media</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f8fafc; font-family: 'Segoe UI', Arial, sans-serif;">
  <div style="background-color: #f8fafc; padding: 32px 14px; color: #1e293b;">
    <div style="max-width: 760px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 4px 20px rgba(0,0,0,0.06);">
      
      <!-- TOP STATUS BAR -->
      <div style="background: linear-gradient(135deg, #0284c7 0%, #0369a1 50%, #4338ca 100%); padding: 22px 20px; text-align: center; color: #ffffff;">
        <span style="display: inline-block; background-color: rgba(255,255,255,0.2); color: #ffffff; padding: 4px 14px; border-radius: 9999px; font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 1px; border: 1px solid rgba(255,255,255,0.3);">
          ⭐ OFFICIAL AUTHENTICATED CREDENTIAL
        </span>
        <h1 style="margin: 10px 0 2px 0; font-size: 20px; font-weight: 900; letter-spacing: 0.5px; text-transform: uppercase;">
          EXECUTIVE TALKS MEDIA BUSINESS INTELLIGENCE
        </h1>
        <p style="margin: 0; font-size: 12px; color: #e0f2fe; letter-spacing: 0.5px;">
          Certificate of Participation & Appreciation • ${eventTitle}
        </p>
      </div>

      <!-- EXACT HD CERTIFICATE ARTWORK VIEW (IDENTICAL TO PORTAL) -->
      <div style="padding: 24px 20px 28px 20px; text-align: center; background-color: #ffffff;">
        
        <p style="margin: 0 0 16px 0; font-size: 15px; color: #0f172a;">
          Dear <strong>${name}</strong>, your official executive certificate has been generated and validated:
        </p>

        <!-- CERTIFICATE DISPLAY CONTAINER (100% IDENTICAL TO PORTAL DOWNLOAD CANVAS) -->
        <div style="border-radius: 16px; overflow: hidden; box-shadow: 0 4px 20px rgba(0,0,0,0.1); border: 2px solid #e2e8f0; display: inline-block; max-width: 100%; background: #ffffff;">
          <a href="${certUrl}" target="_blank" style="display: block;" title="Click to view and download full HD / PDF Certificate">
            <img src="cid:official-certificate-image" alt="Official Certificate of Appreciation - ${name}" style="width: 100%; max-width: 720px; height: auto; display: block;" />
          </a>
        </div>

        <!-- ACTION BUTTON FOR HD PDF / PRINT -->
        <div style="margin-top: 26px;">
          <a href="${certUrl}" target="_blank" style="display: inline-block; background: linear-gradient(135deg, #0284c7 0%, #00aeef 100%); color: #ffffff; text-decoration: none; font-size: 14px; font-weight: 800; padding: 14px 34px; border-radius: 10px; box-shadow: 0 4px 15px rgba(2, 132, 199, 0.3); text-transform: uppercase; letter-spacing: 0.5px;">
            🎓 PRINT / DOWNLOAD OFFICIAL CERTIFICATE (HD / PDF)
          </a>
        </div>

        <!-- VERIFICATION METADATA CHIPS -->
        <div style="margin-top: 20px; padding: 14px 18px; background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; display: inline-block; max-width: 90%;">
          <table style="width: 100%; border-collapse: collapse; font-size: 12px; color: #475569;">
            <tr>
              <td style="text-align: left; padding: 4px 12px 4px 0;">
                Certificate ID: <strong style="color: #0f172a; font-family: monospace; font-size: 13px;">${certId}</strong>
              </td>
              <td style="text-align: right; padding: 4px 0 4px 12px; color: #16a34a; font-weight: 700;">
                ✓ Real Database Verified Gate Attendance
              </td>
            </tr>
            <tr>
              <td colspan="2" style="text-align: center; padding-top: 8px; border-top: 1px solid #e2e8f0; color: #64748b; font-size: 11px;">
                Direct Verification Link: <a href="${certUrl}" style="color: #0284c7; text-decoration: none; font-weight: 600;">${certUrl}</a>
              </td>
            </tr>
          </table>
        </div>

      </div>

      <!-- FOOTER -->
      <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 18px 20px; text-align: center; color: #64748b; font-size: 11px;">
        <p style="margin: 0; color: #334155; font-weight: 700;">Executive Talks Media Business Intelligence Directorate</p>
        <p style="margin: 4px 0 0 0;">Cyber City, Hyderabad, India • <a href="https://www.executivetalksmedia.in" style="color: #0284c7; text-decoration: none; font-weight: 600;">www.executivetalksmedia.in</a></p>
      </div>

    </div>
  </div>
</body>
</html>
  `;
}

// 1. Single-Click E-Certificate Send Endpoint
app.post("/api/admin/certificate/send", authenticateAdmin, async (req, res) => {
  const { regId } = req.body;
  if (!regId) {
    return res.status(400).json({ success: false, message: "Registration ID is required." });
  }

  try {
    let reg: any = null;
    if (pool) {
      const [rows]: any = await pool.query("SELECT * FROM registrations WHERE id = ? LIMIT 1", [regId]);
      if (rows && rows.length > 0) {
        reg = rows[0];
      } else {
        const [delRows]: any = await pool.query("SELECT * FROM delegate_registrations WHERE id = ? LIMIT 1", [regId]);
        if (delRows && delRows.length > 0) {
          reg = delRows[0];
        }
      }
    }

    if (!reg) {
      return res.status(404).json({ success: false, message: "Attendee registration record not found." });
    }

    const candidateEmail = (reg.email || reg.official_email || "").trim();
    if (!candidateEmail) {
      return res.status(400).json({ success: false, message: "Attendee does not have a valid registered email address." });
    }

    const candidateName = reg.name || `${reg.first_name || ""} ${reg.last_name || ""}`.trim() || "Executive Delegate";
    const designation = reg.designation || "";
    const organization = reg.organization || reg.company_name || "";
    const eventTitle = reg.event_title || "Executive Leadership Summit 2026";
    const eventDate = reg.checked_in_at
      ? new Date(reg.checked_in_at).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" })
      : new Date().toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });
    const eventCity = reg.city || "Hyderabad, India";

    // Certificate ID
    const certNum = reg.id.replace(/[^0-9]/g, "").slice(-6) || Math.floor(100000 + Math.random() * 900000);
    const certId = reg.certificate_id || `ETM-CERT-2026-${certNum}`;
    const certUrl = `https://executivetalksmedia.in/certificate/${encodeURIComponent(reg.id)}`;

    // Build Email
    const emailHtml = buildECertificateEmailHtml({
      name: candidateName,
      designation,
      organization,
      eventTitle,
      eventDate,
      eventCity,
      certId,
      certUrl,
    });

    const dynamicCertSubject = await getDynamicEmailSubject("certificate", {
      event_name: eventTitle,
      delegate_name: candidateName,
      pass_id: certId,
      company: organization,
      city: eventCity,
    }, `🎓 Official Certificate of Participation: ${eventTitle} — ${candidateName}`);

    // Generate HD Certificate PNG Buffer identical to CertificatePage
    const certPngBuffer = generateCertificatePngBuffer({
      name: candidateName,
      organization,
      eventTitle,
      eventDate,
      eventVenue: reg.venue || eventCity,
      city: eventCity,
      certId,
    });

    const mailOptions: any = {
      from: `"Executive Talks Media Business Intelligence" <${smtpUser}>`,
      replyTo: replyToEmail || supportEmail || smtpUser,
      to: candidateEmail,
      subject: dynamicCertSubject,
      html: emailHtml,
      attachments: certPngBuffer ? [
        {
          filename: `Certificate-${candidateName.replace(/[^a-zA-Z0-9]/g, "_")}-${certId}.png`,
          content: certPngBuffer,
          cid: "official-certificate-image",
        }
      ] : [],
    };

    const info = await mailTransporter.sendMail(mailOptions);
    console.log(`[Certificate] E-Certificate emailed successfully to ${candidateEmail} (${info.messageId})`);

    // Update database
    if (pool) {
      await pool.query(
        "UPDATE registrations SET certificate_sent_at = NOW(), certificate_id = ? WHERE id = ?",
        [certId, reg.id]
      );
      await pool.query(
        "UPDATE delegate_registrations SET certificate_sent_at = NOW(), certificate_id = ? WHERE id = ?",
        [certId, reg.id]
      );
    }

    if (io) {
      io.to(ADMIN_ROOM).emit("admin_activity", {
        type: "certificate_sent",
        regId: reg.id,
        email: candidateEmail,
        certificateId: certId,
        timestamp: new Date().toISOString(),
      });
    }

    return res.json({
      success: true,
      message: `✅ Official E-Certificate successfully emailed to ${candidateEmail}!`,
      certificateId: certId,
      sentAt: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error("[API] Certificate Send Error:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to dispatch E-Certificate email." });
  }
});

// 2. Bulk E-Certificate Send Endpoint
app.post("/api/admin/certificate/bulk-send", authenticateAdmin, async (req, res) => {
  const { regIds } = req.body;
  if (!Array.isArray(regIds) || regIds.length === 0) {
    return res.status(400).json({ success: false, message: "List of registration IDs is required." });
  }

  try {
    let sentCount = 0;
    let failedCount = 0;

    for (const id of regIds) {
      try {
        let reg: any = null;
        if (pool) {
          const [rows]: any = await pool.query("SELECT * FROM registrations WHERE id = ? LIMIT 1", [id]);
          if (rows && rows.length > 0) {
            reg = rows[0];
          } else {
            const [delRows]: any = await pool.query("SELECT * FROM delegate_registrations WHERE id = ? LIMIT 1", [id]);
            if (delRows && delRows.length > 0) {
              reg = delRows[0];
            }
          }
        }

        if (!reg) continue;
        const candidateEmail = (reg.email || reg.official_email || "").trim();
        if (!candidateEmail) continue;

        const candidateName = reg.name || `${reg.first_name || ""} ${reg.last_name || ""}`.trim() || "Executive Delegate";
        const designation = reg.designation || "";
        const organization = reg.organization || reg.company_name || "";
        const eventTitle = reg.event_title || "Executive Leadership Summit 2026";
        const eventDate = reg.checked_in_at
          ? new Date(reg.checked_in_at).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" })
          : new Date().toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });
        const eventCity = reg.city || "Hyderabad, India";

        const certNum = reg.id.replace(/[^0-9]/g, "").slice(-6) || Math.floor(100000 + Math.random() * 900000);
        const certId = reg.certificate_id || `ETM-CERT-2026-${certNum}`;
        const certUrl = `https://executivetalksmedia.in/certificate/${encodeURIComponent(reg.id)}`;

        const emailHtml = buildECertificateEmailHtml({
          name: candidateName,
          designation,
          organization,
          eventTitle,
          eventDate,
          eventCity,
          certId,
          certUrl,
        });

        const dynamicBulkCertSubject = await getDynamicEmailSubject("certificate", {
          event_name: eventTitle,
          delegate_name: candidateName,
          pass_id: certId,
          company: organization,
          city: eventCity,
        }, `🎓 Official Certificate of Participation: ${eventTitle} — ${candidateName}`);

        // Generate HD Certificate PNG Buffer identical to CertificatePage
        const certPngBuffer = generateCertificatePngBuffer({
          name: candidateName,
          organization,
          eventTitle,
          eventDate,
          eventVenue: reg.venue || eventCity,
          city: eventCity,
          certId,
        });

        await mailTransporter.sendMail({
          from: `"Executive Talks Media Business Intelligence" <${smtpUser}>`,
          replyTo: replyToEmail || supportEmail || smtpUser,
          to: candidateEmail,
          subject: dynamicBulkCertSubject,
          html: emailHtml,
          attachments: certPngBuffer ? [
            {
              filename: `Certificate-${candidateName.replace(/[^a-zA-Z0-9]/g, "_")}-${certId}.png`,
              content: certPngBuffer,
              cid: "official-certificate-image",
            }
          ] : [],
        });

        if (pool) {
          await pool.query(
            "UPDATE registrations SET certificate_sent_at = NOW(), certificate_id = ? WHERE id = ?",
            [certId, reg.id]
          );
          await pool.query(
            "UPDATE delegate_registrations SET certificate_sent_at = NOW(), certificate_id = ? WHERE id = ?",
            [certId, reg.id]
          );
        }
        sentCount++;
      } catch (e) {
        console.error(`[Bulk Certificate] Failed for ID ${id}:`, e);
        failedCount++;
      }
    }

    return res.json({
      success: true,
      message: `🎉 Dispatched ${sentCount} E-Certificates successfully! (${failedCount} failed)`,
      sentCount,
      failedCount,
    });
  } catch (err: any) {
    console.error("[API] Bulk Certificate Error:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to process bulk certificates." });
  }
});

// ==========================================
// REMEMBER & EVENT BROADCAST ALERTS ENDPOINTS
// ==========================================
async function sendEventAlertEmail(params: {
  registrationId: string;
  customSubject?: string;
  customBody?: string;
  customIntro?: string;
  customNotes?: string;
  eventId?: string;
}): Promise<{ success: boolean; email: string; subject: string; sentAt: string }> {
  if (!pool) {
    throw new Error("Database connection is not available.");
  }

  // 1. Fetch Registration
  const [regRows]: any = await pool.query(
    "SELECT * FROM registrations WHERE id = ? LIMIT 1",
    [params.registrationId]
  );
  if (!regRows || regRows.length === 0) {
    throw new Error(`Delegate registration #${params.registrationId} not found.`);
  }
  const reg = escapeHtmlFields(regRows[0]); // delegate-entered text goes into HTML
  const candidateEmail = (reg.email || "").trim();
  if (!candidateEmail) {
    throw new Error(`Delegate #${params.registrationId} does not have a registered email.`);
  }

  // 2. Fetch Associated Event
  let event: any = null;
  const eventTarget = (params.eventId && params.eventId !== "all") ? params.eventId : (reg.event_id || reg.event_title);
  if (eventTarget) {
    const [eventRows]: any = await pool.query(
      "SELECT * FROM events WHERE id = ? OR slug = ? OR title = ? OR slug LIKE ? LIMIT 1",
      [eventTarget, eventTarget, eventTarget, `${eventTarget}%`]
    );
    if (eventRows && eventRows.length > 0) {
      event = eventRows[0];
    }
  }

  const eventTitle = event?.title || reg.event_title || "Executive Talks Media Summit";
  const candidateName = reg.name || `${reg.first_name || ""} ${reg.last_name || ""}`.trim() || "Executive Delegate";
  const eventDate = event?.date || "Upcoming Summit";
  const eventTime = event?.time || "09:00 AM — 06:00 PM IST";
  const eventVenue = event?.venue_address || event?.venue || reg.venue || "Centenary Convention Centre";
  const eventCity = event?.city || reg.registering_city || reg.city || "Hyderabad, India";
  const passId = reg.id;
  const organization = reg.organization || reg.company || "Corporate Organization";
  const category = reg.pass_name || reg.registration_category || "Executive Delegate";

  // 3. Resolve Dynamic Subject and Body Content from Manager or Custom Input
  const emailContent = await getDynamicEmailContent(
    "event_remember_alert",
    {
      event_name: eventTitle,
      delegate_name: candidateName,
      date: eventDate,
      time: eventTime,
      venue: eventVenue,
      city: eventCity,
      pass_id: passId,
      company: organization,
      category: category,
    },
    {
      subject: params.customSubject,
      intro: params.customIntro,
      body: params.customBody,
      notes: params.customNotes,
    }
  );

  // 4. Construct Branded Responsive HTML
  const emailHtml = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${emailContent.subject}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1e293b;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f8fafc; padding: 30px 12px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="max-width: 600px; width: 100%; background-color: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 4px 20px rgba(0,0,0,0.06);">
          
          <!-- BRAND TOP BAR -->
          <tr>
            <td style="padding: 20px 28px; background-color: #ffffff; border-bottom: 2px solid #00aeef;">
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td>
                    <img src="https://executivetalksmedia.in/assets/executivetalks-logo-Br69z8Hu.jpeg" alt="Executive Talks Media" height="38" style="height: 38px; max-width: 175px; object-fit: contain; display: block;" />
                  </td>
                  <td align="right">
                    <span style="display: inline-block; background-color: #e0f2fe; border: 1px solid #7dd3fc; color: #0284c7; font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.8px; padding: 5px 12px; border-radius: 20px;">
                      ⏰ EVENT ALERT
                    </span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- EVENT BANNER -->
          <tr>
            <td style="padding: 24px 28px 16px 28px; background-color: #f8fafc; border-bottom: 1px solid #e2e8f0;">
              <span style="display: inline-block; font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 1.5px; color: #0284c7; margin-bottom: 6px;">
                EXECUTIVE BRIEFING & ATTENDANCE UPDATE
              </span>
              <h1 style="margin: 0 0 6px 0; color: #0f172a; font-size: 22px; font-weight: 800; line-height: 1.3;">
                ${eventTitle}
              </h1>
              <p style="margin: 0; color: #475569; font-size: 13px; font-weight: 500;">
                Personalized delegate update for <strong style="color: #0f172a;">${candidateName}</strong>
              </p>
            </td>
          </tr>

          <!-- CONTENT BODY -->
          <tr>
            <td style="padding: 24px 28px;">
              <p style="margin: 0 0 16px 0; color: #0f172a; font-size: 15px; font-weight: 700;">
                ${emailContent.intro}
              </p>
              
              <div style="color: #1e293b; font-size: 14px; line-height: 1.7;">
                ${emailContent.bodyHtml}
              </div>

              <!-- KEY LOGISTICS CARD -->
              <table width="100%" cellpadding="0" cellspacing="0" style="margin: 22px 0; background-color: #ffffff; border-radius: 12px; border: 1px solid #e2e8f0; overflow: hidden;">
                <tr>
                  <td style="padding: 12px 18px; border-bottom: 1px solid #e2e8f0; background-color: #f8fafc;">
                    <span style="color: #0284c7; font-weight: 800; font-size: 12px; text-transform: uppercase; letter-spacing: 0.5px;">
                      📍 Official Summit Details & Pass Coordinates
                    </span>
                  </td>
                </tr>
                <tr>
                  <td style="padding: 16px 18px;">
                    <table width="100%" cellpadding="0" cellspacing="0" style="font-size: 13px; color: #1e293b;">
                      <tr>
                        <td style="padding: 7px 0; width: 34%; color: #64748b; font-weight: 600;">📅 Summit Date:</td>
                        <td style="padding: 7px 0; color: #0f172a; font-weight: 700;">${eventDate}</td>
                      </tr>
                      <tr>
                        <td style="padding: 7px 0; color: #64748b; font-weight: 600;">⏰ Timing:</td>
                        <td style="padding: 7px 0; color: #0f172a; font-weight: 700;">${eventTime}</td>
                      </tr>
                      <tr>
                        <td style="padding: 7px 0; color: #64748b; font-weight: 600;">🏢 Venue:</td>
                        <td style="padding: 7px 0; color: #0284c7; font-weight: 700;">${eventVenue}</td>
                      </tr>
                      <tr>
                        <td style="padding: 7px 0; color: #64748b; font-weight: 600;">📍 City:</td>
                        <td style="padding: 7px 0; color: #0f172a; font-weight: 700;">${eventCity}</td>
                      </tr>
                      <tr>
                        <td style="padding: 7px 0; color: #64748b; font-weight: 600;">🎫 Delegate ID:</td>
                        <td style="padding: 7px 0; color: #d97706; font-family: monospace; font-weight: 800; font-size: 13px;">${passId}</td>
                      </tr>
                      ${organization ? `
                      <tr>
                        <td style="padding: 7px 0; color: #64748b; font-weight: 600;">🏢 Organization:</td>
                        <td style="padding: 7px 0; color: #0f172a; font-weight: 700;">${organization}</td>
                      </tr>` : ""}
                    </table>
                  </td>
                </tr>
              </table>

              ${emailContent.notes ? `
              <p style="margin: 14px 0 0 0; color: #475569; font-size: 12px; font-style: italic; border-left: 3px solid #0284c7; background-color: #f0f9ff; padding: 10px 14px; border-radius: 4px;">
                ${emailContent.notes}
              </p>` : ""}

              <!-- PORTAL CTA -->
              <div style="text-align: center; margin-top: 26px;">
                <a href="https://www.executivetalksmedia.in/events" target="_blank" style="display: inline-block; background: linear-gradient(135deg, #0284c7 0%, #00aeef 100%); color: #ffffff; text-decoration: none; font-size: 13px; font-weight: 800; padding: 13px 28px; border-radius: 10px; box-shadow: 0 4px 15px rgba(2, 132, 199, 0.3); text-transform: uppercase; letter-spacing: 0.5px;">
                  🌐 View Official Event Portal
                </a>
              </div>
            </td>
          </tr>

          <!-- FOOTER -->
          <tr>
            <td style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 20px; text-align: center; color: #64748b; font-size: 11px;">
              <p style="margin: 0; color: #334155; font-weight: 700;">Executive Talks Media Business Intelligence Directorate</p>
              <p style="margin: 4px 0 0 0;">Cyber City, Hyderabad, India • <a href="https://www.executivetalksmedia.in" style="color: #0284c7; text-decoration: none; font-weight: 600;">www.executivetalksmedia.in</a></p>
              <p style="margin: 6px 0 0 0; color: #64748b;">For registration inquiries or venue assistance: <a href="mailto:registration@executivetalksmedia.in" style="color: #0284c7; text-decoration: none; font-weight: 600;">registration@executivetalksmedia.in</a></p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `;

  // 5. Send via Hostinger SMTP Mailer
  const mailOptions = {
    from: `"Executive Talks Media Business Intelligence" <${smtpUser}>`,
    replyTo: replyToEmail || supportEmail || smtpUser,
    to: candidateEmail,
    subject: emailContent.subject,
    html: emailHtml,
  };

  const info = await mailTransporter.sendMail(mailOptions);
  console.log(`[Alert] Sent to ${candidateEmail} for event ${eventTitle} (MessageId: ${info.messageId})`);

  // 6. Record Timestamp in Database
  const sentAt = new Date().toISOString();
  await pool.query("UPDATE registrations SET alert_sent_at = NOW() WHERE id = ?", [reg.id]);

  return {
    success: true,
    email: candidateEmail,
    subject: emailContent.subject,
    sentAt,
  };
}

// 1. Single Alert Dispatch Endpoint
app.post("/api/admin/remember/send", authenticateAdmin, async (req, res) => {
  const registrationId = req.body.registrationId || req.body.registration_id;
  const eventId = req.body.eventId || req.body.event_id;
  const customSubject = req.body.customSubject || req.body.custom_subject;
  const customBody = req.body.customBody || req.body.custom_body || req.body.custom_body_template;
  const customIntro = req.body.customIntro || req.body.custom_intro || req.body.custom_body_intro;
  const customNotes = req.body.customNotes || req.body.custom_notes || req.body.custom_body_notes;

  if (!registrationId) {
    return res.status(400).json({ success: false, message: "Registration ID is required." });
  }

  try {
    const result = await sendEventAlertEmail({
      registrationId,
      eventId,
      customSubject,
      customBody,
      customIntro,
      customNotes,
    });

    if (io) {
      io.to(ADMIN_ROOM).emit("admin_activity", {
        type: "event_alert_sent",
        registrationId,
        email: result.email,
        timestamp: result.sentAt,
      });
    }

    return res.json({
      success: true,
      message: `✅ Alert email successfully dispatched to ${result.email}!`,
      sentAt: result.sentAt,
      subject: result.subject,
    });
  } catch (err: any) {
    console.error("[API] Remember Send Error:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to dispatch alert email." });
  }
});

// 2. Bulk Alert Dispatch Endpoint
app.post("/api/admin/remember/bulk-send", authenticateAdmin, async (req, res) => {
  const rawIds = req.body.registrationIds || req.body.registration_ids;
  const eventId = req.body.eventId || req.body.event_id;
  const customSubject = req.body.customSubject || req.body.custom_subject;
  const customBody = req.body.customBody || req.body.custom_body || req.body.custom_body_template;
  const customIntro = req.body.customIntro || req.body.custom_intro || req.body.custom_body_intro;
  const customNotes = req.body.customNotes || req.body.custom_notes || req.body.custom_body_notes;

  const registrationIds = Array.isArray(rawIds) ? rawIds : [];
  if (registrationIds.length === 0) {
    return res.status(400).json({ success: false, message: "List of registration IDs is required." });
  }

  let sentCount = 0;
  let failedCount = 0;
  const errors: string[] = [];

  for (const id of registrationIds) {
    try {
      await sendEventAlertEmail({
        registrationId: id,
        eventId,
        customSubject,
        customBody,
        customIntro,
        customNotes,
      });
      sentCount++;
    } catch (err: any) {
      failedCount++;
      errors.push(`ID ${id}: ${err.message}`);
    }
  }

  if (io && sentCount > 0) {
    io.to(ADMIN_ROOM).emit("admin_activity", {
      type: "event_bulk_alerts_sent",
      count: sentCount,
      timestamp: new Date().toISOString(),
    });
  }

  return res.json({
    success: true,
    message: `🎉 Successfully dispatched alerts to ${sentCount} registered delegate(s)!${failedCount > 0 ? ` (${failedCount} failed)` : ""}`,
    sentCount,
    failedCount,
    errors: errors.slice(0, 5),
  });
});

// Test SMTP Mail Delivery Endpoint
app.post("/api/admin/mail/test-delivery", authenticateAdmin, async (req, res) => {
  const { testEmail } = req.body;
  const recipient = (testEmail || smtpUser).trim();

  try {
    const info = await mailTransporter.sendMail({
      from: `"Executive Talks Media Business Intelligence" <${smtpUser}>`,
      replyTo: replyToEmail || supportEmail || smtpUser,
      to: recipient,
      subject: `✅ SMTP Diagnostic Delivery Test — ${new Date().toLocaleTimeString("en-IN")}`,
      text: `Hello,

This is a confirmation test email dispatched from Executive Talks Media Business Intelligence system.
SMTP Server: ${smtpHost}:${smtpPort}
Sender: ${smtpUser}
Recipient: ${recipient}
Timestamp: ${new Date().toISOString()}

All mail dispatch services (registration tickets, passes, invoice receipts, and certificates) are operating normally.`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; padding: 24px; background-color: #ffffff;">
          <h2 style="color: #0891b2; margin-top: 0;">✅ SMTP Diagnostic Delivery Test</h2>
          <p style="color: #334155; font-size: 14px;">This test confirms that your outbound Hostinger SMTP configuration is active, authorized, and delivering messages.</p>
          <table style="width: 100%; border-collapse: collapse; font-size: 13px; margin: 16px 0;">
            <tr><td style="padding: 6px 0; color: #64748b;">Host:</td><td style="font-weight: bold;">${smtpHost}:${smtpPort}</td></tr>
            <tr><td style="padding: 6px 0; color: #64748b;">Sender:</td><td style="font-weight: bold;">${smtpUser}</td></tr>
            <tr><td style="padding: 6px 0; color: #64748b;">Recipient:</td><td style="font-weight: bold;">${recipient}</td></tr>
          </table>
          <p style="color: #16a34a; font-weight: bold; font-size: 13px; margin-bottom: 0;">All automated notifications, passes, and certificate dispatches are active.</p>
        </div>
      `,
    });

    return res.json({
      success: true,
      message: `Test email successfully dispatched to ${recipient}!`,
      messageId: info.messageId,
    });
  } catch (err: any) {
    console.error("[API] Test Mail Send Error:", err);
    return res.status(500).json({
      success: false,
      message: `Failed to deliver test email: ${err.message}`,
    });
  }
});

// 2c. Auto-Generate Sequential Certificate IDs for an Event / All Events
app.post("/api/admin/certificates/auto-generate-ids", authenticateAdmin, async (req, res) => {
  const { eventId, prefix, startSeq = 1, padding = 3, overwriteExisting = false } = req.body;

  try {
    if (!pool) {
      return res.status(500).json({ success: false, message: "Database connection not available." });
    }

    let targetEventTitle = "";
    let derivedPrefix = (prefix || "").trim().toUpperCase();

    if (eventId && eventId !== "all") {
      const [evtRows]: any = await pool.query("SELECT id, title, certificate_settings FROM events WHERE id = ? LIMIT 1", [eventId]);
      if (evtRows && evtRows.length > 0) {
        targetEventTitle = evtRows[0].title;
        if (!derivedPrefix) {
          // Derive 3-letter acronym from event title, e.g. "HR RECALL 2K26" -> "HRR", "PROCUREMENT LEADERSHIP" -> "PLS"
          const words = targetEventTitle.replace(/[^A-Za-z0-9\s]/g, "").split(/\s+/).filter(Boolean);
          if (words.length >= 2) {
            derivedPrefix = `ETM-${words.map((w: string) => w[0]).join("").slice(0, 4).toUpperCase()}`;
          } else if (words.length === 1) {
            derivedPrefix = `ETM-${words[0].slice(0, 3).toUpperCase()}`;
          } else {
            derivedPrefix = "ETM-CERT";
          }
        }
      }
    }

    if (!derivedPrefix) {
      derivedPrefix = "ETM-CERT";
    }
    if (!derivedPrefix.startsWith("ETM-")) {
      derivedPrefix = `ETM-${derivedPrefix}`;
    }

    // Query registrations for the target event or all events
    let regQuery = "SELECT id, created_at, certificate_id, name, event_title FROM registrations";
    const queryParams: any[] = [];
    if (targetEventTitle) {
      regQuery += " WHERE event_id = ? OR event_title = ? OR event_title LIKE ?";
      queryParams.push(eventId, targetEventTitle, `%${targetEventTitle.slice(0, 20)}%`);
    }
    regQuery += " ORDER BY created_at ASC, id ASC";

    const [rows]: any = await pool.query(regQuery, queryParams);

    let currentSeq = parseInt(String(startSeq), 10) || 1;
    const padLen = parseInt(String(padding), 10) || 3;
    let updatedCount = 0;
    const assignments: Array<{ id: string; name: string; certificate_id: string }> = [];

    for (const row of rows || []) {
      if (!overwriteExisting && row.certificate_id && row.certificate_id.trim()) {
        continue;
      }
      const seqStr = String(currentSeq).padStart(padLen, "0");
      const generatedCertId = `${derivedPrefix}-${seqStr}`;

      await pool.query("UPDATE registrations SET certificate_id = ? WHERE id = ?", [generatedCertId, row.id]);
      await pool.query("UPDATE delegate_registrations SET certificate_id = ? WHERE id = ?", [generatedCertId, row.id]);

      assignments.push({
        id: row.id,
        name: row.name || "Delegate",
        certificate_id: generatedCertId,
      });

      currentSeq++;
      updatedCount++;
    }

    if (io) {
      io.to(ADMIN_ROOM).emit("admin_activity", {
        type: "certificates_generated",
        updatedCount,
        eventId,
        prefix: derivedPrefix,
        timestamp: new Date().toISOString(),
      });
    }

    return res.json({
      success: true,
      message: `🎉 Successfully assigned ${updatedCount} sequential Certificate IDs (e.g. ${derivedPrefix}-${String(startSeq).padStart(padLen, "0")})!`,
      updatedCount,
      prefix: derivedPrefix,
      nextSeq: currentSeq,
      assignments,
    });
  } catch (err: any) {
    console.error("[API] Generate Certificate IDs Error:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to generate certificate IDs." });
  }
});

// 2d. Assign / Update Single Candidate Certificate ID
app.put("/api/admin/certificates/assign-id", authenticateAdmin, async (req, res) => {
  const { regId, certId } = req.body;
  if (!regId || !certId) {
    return res.status(400).json({ success: false, message: "Registration ID and Certificate ID are required." });
  }

  try {
    if (!pool) {
      return res.status(500).json({ success: false, message: "Database connection not available." });
    }

    const cleanCertId = certId.trim().toUpperCase();

    await pool.query("UPDATE registrations SET certificate_id = ? WHERE id = ?", [cleanCertId, regId]);
    await pool.query("UPDATE delegate_registrations SET certificate_id = ? WHERE id = ?", [cleanCertId, regId]);

    if (io) {
      io.to(ADMIN_ROOM).emit("admin_activity", {
        type: "certificate_id_assigned",
        regId,
        certificateId: cleanCertId,
        timestamp: new Date().toISOString(),
      });
    }

    return res.json({
      success: true,
      message: `✅ Certificate ID updated to ${cleanCertId}!`,
      certificate_id: cleanCertId,
    });
  } catch (err: any) {
    console.error("[API] Assign Certificate ID Error:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to assign certificate ID." });
  }
});

// 3. Public Verifiable Certificate Data Endpoint
app.get("/api/certificate/:regId", async (req, res) => {
  const { regId } = req.params;
  if (!regId) {
    return res.status(400).json({ success: false, message: "Registration ID is required." });
  }

  try {
    let reg: any = null;
    if (pool) {
      const [rows]: any = await pool.query(
        "SELECT id, name, first_name, last_name, email, organization, designation, city, event_title, pass_name, registration_category, checkin_status, checked_in_at, certificate_sent_at, certificate_id FROM registrations WHERE id = ? OR certificate_id = ? LIMIT 1",
        [regId, regId]
      );
      if (rows && rows.length > 0) {
        reg = rows[0];
      } else {
        const [delRows]: any = await pool.query(
          "SELECT id, name, first_name, last_name, email, organization, designation, city, event_title, pass_name, registration_category, checkin_status, checked_in_at, certificate_sent_at, certificate_id FROM delegate_registrations WHERE id = ? OR certificate_id = ? LIMIT 1",
          [regId, regId]
        );
        if (delRows && delRows.length > 0) {
          reg = delRows[0];
        }
      }
    }

    if (!reg) {
      return res.status(404).json({ success: false, message: "Certificate credential not found." });
    }

    const candidateName = reg.name || `${reg.first_name || ""} ${reg.last_name || ""}`.trim() || "Executive Delegate";
    const certNum = reg.id.replace(/[^0-9]/g, "").slice(-6) || "202601";
    const certId = reg.certificate_id || `ETM-CERT-2026-${certNum}`;

    let certificateSettings: any = null;
    let eventVenue = "Radisson Hotel, Hyderabad";
    let eventDate = reg.checked_in_at
      ? new Date(reg.checked_in_at).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" })
      : "11th December 2026";

    if (pool && reg.event_title) {
      try {
        const [evtRows]: any = await pool.query(
          "SELECT id, title, date, venue, city, certificate_settings FROM events WHERE title = ? OR title LIKE ? LIMIT 1",
          [reg.event_title, `%${reg.event_title.slice(0, 20)}%`]
        );
        if (evtRows && evtRows.length > 0) {
          const ev = evtRows[0];
          if (ev.venue) eventVenue = ev.venue;
          if (ev.date) eventDate = ev.date;
          if (ev.certificate_settings) {
            certificateSettings = typeof ev.certificate_settings === "string" ? JSON.parse(ev.certificate_settings) : ev.certificate_settings;
          }
        }
      } catch (e) {}
    }

    return res.json({
      success: true,
      certificate: {
        id: reg.id,
        certId,
        candidateName,
        designation: reg.designation || "",
        organization: reg.organization || "",
        eventTitle: reg.event_title || "Executive Leadership Summit 2026",
        eventDate,
        eventVenue,
        city: reg.city || "Hyderabad, India",
        checkinStatus: reg.checkin_status || "Present",
        checkedInAt: reg.checked_in_at || new Date().toISOString(),
        issueDate: reg.certificate_sent_at || reg.checked_in_at || new Date().toISOString(),
        verified: true,
        certificate_settings: certificateSettings,
      },
    });
  } catch (err: any) {
    console.error("[API] Fetch Certificate Error:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to fetch certificate." });
  }
});

// 3. Event registration endpoint
app.post("/api/events/register", async (req, res) => {
  const {
    firstName,
    lastName,
    name: bodyName,
    email,
    phone,
    contactNumber,
    companyName,
    organization,
    designation,
    city,
    country,
    registrationCategory,
    registeringCity,
    referralSource,
    eventId,
    eventTitle,
    paymentStatus,
    paymentId,
    razorpayOrderId,
    paymentAmount,
    couponApplied,
  } = req.body;

  const effectiveFirstName = firstName || (bodyName ? bodyName.split(" ")[0] : "Delegate");
  const effectiveLastName = lastName || (bodyName ? bodyName.split(" ").slice(1).join(" ") : "");
  const fullName = bodyName || `${effectiveFirstName} ${effectiveLastName}`.trim();
  const effectivePhone = phone || contactNumber || "N/A";
  const effectiveOrganization = companyName || organization || "Independent Leader";
  const effectiveDesignation = designation || "Executive Delegate";
  const effectiveCategory = registrationCategory || "Delegate";
  const effectiveEventTitle = eventTitle || "CISO Conclave & Awards 2026";
  const effectiveEventId = eventId || "ciso-conclave-2026";
  const effectivePaymentStatus = paymentStatus || (paymentId ? "Paid" : (paymentAmount > 0 ? "Pending" : "Free"));
  const effectiveAmount = Number(paymentAmount) || 0;

  if (!email || !isValidEmail(email)) {
    return res.status(400).json({
      success: false,
      message: "Please provide a valid official email address.",
    });
  }

  if (effectivePhone && effectivePhone !== "N/A" && !isValidPhone(effectivePhone)) {
    return res.status(400).json({
      success: false,
      message: "Please provide a valid 10-digit mobile number.",
    });
  }

  // Server-side Google reCAPTCHA verification (fail-closed whenever a secret is configured)
  const captcha = await verifyRecaptcha(req.body.recaptchaToken, req.ip);
  if (!captcha.ok) {
    return res.status(400).json({ success: false, message: captcha.message });
  }

  // A client-supplied id may only resume the caller's own unfinished registration
  let reqRegId = typeof req.body.id === "string" ? req.body.id.trim() : "";
  if (reqRegId) {
    const existingById = await getRegistrationById(reqRegId);
    if (existingById && (isPaidOrConfirmed(existingById) || String(existingById.email || "").trim().toLowerCase() !== String(email).trim().toLowerCase())) {
      reqRegId = "";
    }
  }
  const regId = reqRegId || `REG-${Date.now()}-${crypto.randomInt(1000, 9999)}`;
  let finalRegId = regId;

  const newRegistration = {
    id: regId,
    name: fullName,
    first_name: effectiveFirstName,
    last_name: effectiveLastName,
    email,
    phone: effectivePhone,
    organization: effectiveOrganization,
    designation: effectiveDesignation,
    city: city || "N/A",
    country: country || "India",
    registration_category: effectiveCategory,
    registering_city: registeringCity || city || "N/A",
    referral_source: referralSource || "Direct",
    event_id: effectiveEventId,
    event_title: effectiveEventTitle,
    payment_status: effectivePaymentStatus,
    payment_id: paymentId || null,
    razorpay_order_id: razorpayOrderId || null,
    payment_amount: effectiveAmount,
    coupon_applied: couponApplied || null,
    created_at: new Date().toISOString(),
  };

  try {
    if (pool) {
      // SECURITY: the client cannot declare itself "Paid" — paymentId is verified with Razorpay,
      // and ₹0 registrations are only confirmed for events/passes that are genuinely free.
      let regStatus = "Pending";
      let pStatus = "Pending";
      if (paymentId) {
        const check = await verifyRazorpayPaymentServerSide(paymentId, razorpayOrderId, regId);
        if (check.ok) {
          const minimum = await getMinimumLegitAmount(effectiveEventId, effectiveCategory, couponApplied);
          if (minimum !== null && check.amount + 1 < minimum) {
            pStatus = "Paid (Amount Mismatch - Review)";
          } else {
            pStatus = "Paid";
            regStatus = "Confirmed";
          }
          newRegistration.payment_amount = check.amount;
        } else {
          console.warn(`[Security] /api/events/register payment ${paymentId} not verified: ${check.reason}`);
          pStatus = "Paid (Verification Pending)";
        }
      } else if (effectiveAmount === 0) {
        if (await isFreeRegistrationAllowed(effectiveEventId, effectiveCategory, couponApplied)) {
          pStatus = "Approved (Free Pass)";
          regStatus = "Confirmed";
        } else {
          pStatus = "Pending";
        }
      }
      newRegistration.payment_status = pStatus;
      const paymentSignature = req.body.paymentSignature || null;
      const paymentMethod = req.body.paymentMethod || "Razorpay";

      const [existing]: any = await pool.query(
        "SELECT id FROM registrations WHERE id = ? OR (email = ? AND event_id = ? AND payment_status = 'Pending')",
        [regId, email.trim(), effectiveEventId]
      );

      if (existing && existing.length > 0) {
        finalRegId = existing[0].id;
        newRegistration.id = finalRegId;
        await pool.query(
          `UPDATE registrations SET
            name = ?, first_name = ?, last_name = ?, phone = ?, organization = ?, designation = ?,
            city = ?, country = ?, registration_category = ?, registering_city = ?, referral_source = ?,
            payment_status = ?, payment_id = ?, razorpay_order_id = ?, payment_amount = ?, coupon_applied = ?,
            payment_method = ?, payment_signature = ?, status = ?
          WHERE id = ?`,
          [
            fullName,
            effectiveFirstName,
            effectiveLastName,
            effectivePhone,
            effectiveOrganization,
            effectiveDesignation,
            city || "N/A",
            country || "India",
            effectiveCategory,
            registeringCity || city || "N/A",
            referralSource || "Direct",
            pStatus,
            paymentId || null,
            razorpayOrderId || null,
            newRegistration.payment_amount,
            couponApplied || null,
            paymentMethod,
            paymentSignature,
            regStatus,
            finalRegId,
          ]
        );
      } else {
        await pool.query(
          `INSERT INTO registrations (
            id, name, first_name, last_name, email, phone, organization, designation, city, country, registration_category, registering_city, referral_source, event_id, event_title, payment_status, payment_id, razorpay_order_id, payment_amount, coupon_applied, payment_method, payment_signature, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            finalRegId,
            fullName,
            effectiveFirstName,
            effectiveLastName,
            email,
            effectivePhone,
            effectiveOrganization,
            effectiveDesignation,
            city || "N/A",
            country || "India",
            effectiveCategory,
            registeringCity || city || "N/A",
            referralSource || "Direct",
            effectiveEventId,
            effectiveEventTitle,
            pStatus,
            paymentId || null,
            razorpayOrderId || null,
            newRegistration.payment_amount,
            couponApplied || null,
            paymentMethod,
            paymentSignature,
            regStatus,
          ]
        );
      }
    }

    // Get total count
    let totalCount = 1;
    if (pool) {
      const [rows]: any = await pool.query("SELECT COUNT(*) as count FROM registrations");
      totalCount = rows[0]?.count || 1;
    }

    // REALTIME BROADCAST
    io.to(ADMIN_ROOM).emit("new_registration", {
      registration: newRegistration,
      totalRegistrations: totalCount,
      message: `🎉 ${effectiveFirstName} (${effectiveCategory}) registered for ${effectiveEventTitle}!`,
    });

    // AUTOMATED EMAIL CONFIRMATION (Sent for completed payments, free passes, or confirmed registrations)
    let emailSent = false;
    if (newRegistration.payment_status === "Paid" || newRegistration.payment_status === "Approved (Free Pass)") {
      emailSent = await sendRegistrationConfirmationEmail({
        registrationId: finalRegId,
        firstName: effectiveFirstName,
        lastName: effectiveLastName,
        fullName,
        email,
        phone: effectivePhone,
        organization: effectiveOrganization,
        designation: effectiveDesignation,
        city: city || "N/A",
        country: country || "India",
        registrationCategory: effectiveCategory,
        registeringCity: registeringCity || city || "N/A",
        referralSource: referralSource || "Direct",
        eventId: effectiveEventId,
        eventTitle: effectiveEventTitle,
        paymentStatus: newRegistration.payment_status,
        paymentId: paymentId || undefined,
        razorpayOrderId: razorpayOrderId || undefined,
        paymentAmount: newRegistration.payment_amount,
        couponApplied: couponApplied || undefined,
        createdAt: newRegistration.created_at,
      });
    }

    return res.status(201).json({
      success: true,
      message: "Registration successful!",
      emailSent,
      data: newRegistration,
    });
  } catch (err: any) {
    console.error("Registration DB Error:", err);
    return res.status(500).json({ success: false, message: err.message || "Database registration error." });
  }
});

  // 3b. CMS Managed Delegate Registration endpoint
  app.post("/api/delegate-registrations", async (req, res) => {
    const {
      fullName,
      designation,
      organization,
      officialEmail,
      mobileNumber,
      city,
      awardsNomination,
      companyName,
      website,
      industry,
      location,
      gstNumber,
      contactPersonName,
      contactPersonDesignation,
      contactPersonEmail,
      contactPersonPhone,
    } = req.body;

    if (!fullName || !officialEmail || !companyName) {
      return res.status(400).json({
        success: false,
        message: "Full Name, Official Email, and Company Name are required.",
      });
    }

    const delId = `DEL-${Date.now()}`;
    const timestamp = new Date().toISOString();

    try {
      if (pool) {
        // 1. Insert into delegate_registrations table
        await pool.query(
          `INSERT INTO delegate_registrations (
            id, full_name, designation, organization, official_email, mobile_number, city, awards_nomination, company_name, website, industry, location, gst_number, contact_person_name, contact_person_designation, contact_person_email, contact_person_phone
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            delId,
            fullName,
            designation || "N/A",
            organization || companyName || "N/A",
            officialEmail,
            mobileNumber || "N/A",
            city || "N/A",
            awardsNomination || "No",
            companyName,
            website || "",
            industry || "Technology & IT",
            location || city || "N/A",
            gstNumber || "",
            contactPersonName || fullName,
            contactPersonDesignation || designation || "N/A",
            contactPersonEmail || officialEmail,
            contactPersonPhone || mobileNumber || "N/A",
          ]
        );

        // 2. Also sync to registrations table for instant Admin Dashboard visibility
        const nameParts = fullName.trim().split(" ");
        const firstName = nameParts[0] || fullName;
        const lastName = nameParts.slice(1).join(" ") || "";
        await pool.query(
          `INSERT INTO registrations (
            id, name, first_name, last_name, email, phone, organization, designation, city, country, registration_category, registering_city, referral_source, event_id, event_title
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            delId,
            fullName,
            firstName,
            lastName,
            officialEmail,
            mobileNumber,
            organization || companyName,
            designation,
            city,
            "India",
            "Executive Delegate Pass",
            location || city,
            awardsNomination === "Yes" ? "Awards Nomination (Yes)" : "Direct Registration",
            "delegate-executive-pass",
            `Corporate Delegate Pass (${companyName})`,
          ]
        );
      }

      const newRegData = {
        id: delId,
        name: fullName,
        email: officialEmail,
        phone: mobileNumber,
        organization: organization || companyName,
        designation,
        event_id: "delegate-executive-pass",
        event_title: `Corporate Delegate Pass (${companyName})`,
        created_at: timestamp,
      };

      // Realtime Broadcast
      io.to(ADMIN_ROOM).emit("new_registration", {
        registration: newRegData,
        message: `🎉 Executive Delegate: ${fullName} (${companyName}) registered!`,
      });

      // Email Confirmation with QR Code & Full Delegate Details
      const nameParts = fullName.trim().split(" ");
      const firstName = nameParts[0] || fullName;
      const lastName = nameParts.slice(1).join(" ") || "";

      const emailSent = await sendRegistrationConfirmationEmail({
        registrationId: delId,
        firstName,
        lastName,
        fullName,
        email: officialEmail,
        phone: mobileNumber || "N/A",
        organization: companyName || organization || "N/A",
        designation: designation || "Executive Delegate",
        city: city || "N/A",
        country: "India",
        registrationCategory: "Corporate Executive Delegate Pass",
        registeringCity: location || city || "N/A",
        referralSource: awardsNomination === "Yes" ? "Awards Nomination (Yes)" : "Direct Registration",
        eventId: "delegate-executive-pass",
        eventTitle: `Corporate Delegate Platform (${companyName})`,
        paymentStatus: "Free",
        paymentAmount: 0,
        createdAt: timestamp,
      });

      return res.status(201).json({
        success: true,
        message: "Delegate Registration submitted successfully!",
        emailSent,
        data: newRegData,
      });
    } catch (err: any) {
      console.error("Delegate Registration DB Error:", err);
      return res.status(500).json({ success: false, message: err.message || "Database insertion error." });
    }
  });


// 4. Contact form submission
app.post("/api/contact", async (req, res) => {
  const { name, email, phone, enquiryType, message, organization, designation } = req.body;

  if (!name || !email || !message) {
    return res.status(400).json({
      success: false,
      message: "Name, email, and message are required.",
    });
  }

  if (!isValidEmail(email)) {
    return res.status(400).json({
      success: false,
      message: "Please enter a valid email address (e.g. name@company.com).",
    });
  }

  if (!isValidName(name)) {
    return res.status(400).json({
      success: false,
      message: "Please enter a valid Full Name.",
    });
  }

  if (phone && phone !== "N/A" && !isValidPhone(phone)) {
    return res.status(400).json({
      success: false,
      message: "Please enter a valid 10-digit phone number.",
    });
  }

  let finalMessage = message;
  if (organization || designation) {
    const metaParts = [
      organization ? `Organization: ${organization}` : "",
      designation ? `Designation: ${designation}` : "",
    ].filter(Boolean).join(" | ");
    if (metaParts && !finalMessage.includes(organization || "")) {
      finalMessage = `[${metaParts}]\n\n${finalMessage}`;
    }
  }

  const enqId = `ENQ-${Date.now()}`;
  const newEnquiry = {
    id: enqId,
    name,
    email,
    phone: phone || "N/A",
    enquiryType: enquiryType || "General Enquiry",
    message: finalMessage,
    submittedAt: new Date().toISOString(),
  };

  try {
    if (pool) {
      await pool.query(
        "INSERT INTO contacts (id, name, email, phone, enquiry_type, message) VALUES (?, ?, ?, ?, ?, ?)",
        [enqId, name, email, newEnquiry.phone, newEnquiry.enquiryType, finalMessage]
      );
    }

    // REALTIME BROADCAST
    io.to(ADMIN_ROOM).emit("new_contact_enquiry", {
      enquiry: newEnquiry,
      notification: `📩 New enquiry received from ${name} (${newEnquiry.enquiryType})`,
    });
    // Public visitors only get an anonymous notice (no names / emails / phone numbers)
    io.except(ADMIN_ROOM).emit("new_contact_enquiry", {
      notification: `📩 New enquiry received (${newEnquiry.enquiryType})`,
    });

    // Send admin email notification to registration@executivetalksmedia.in & srikanth@executivetalksmedia.in
    sendContactAdminNotificationEmail(newEnquiry).catch(err => console.error("Contact admin email notification error:", err));

    // Send acknowledgement confirmation email to the user
    sendContactUserConfirmationEmail(newEnquiry).catch(err => console.error("Contact user confirmation email error:", err));

    return res.status(201).json({
      success: true,
      message: "Your message has been received! Our team will get back to you shortly.",
      data: newEnquiry,
    });
  } catch (err) {
    console.error("Contact DB Error:", err);
    return res.status(500).json({ success: false, message: "Database enquiry error." });
  }
});

// --- ADMIN AUTH & DASHBOARD ENDPOINTS ---

// Admin Login Route
app.post("/api/admin/login", async (req, res) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ success: false, message: "Email and password are required." });
  }

  try {
    if (!pool) {
      return res.status(500).json({ success: false, message: "Database not connected." });
    }

    const [rows]: any = await pool.query("SELECT * FROM admins WHERE email = ?", [email.toLowerCase().trim()]);
    if (rows.length === 0) {
      return res.status(401).json({ success: false, message: "Invalid admin email or password." });
    }

    const admin = rows[0];
    const passwordValid = await bcrypt.compare(password, admin.password);

    if (!passwordValid) {
      return res.status(401).json({ success: false, message: "Invalid admin email or password." });
    }

    // Generate JWT Token
    const token = jwt.sign(
      { id: admin.id, email: admin.email, name: admin.name, role: admin.role },
      JWT_SECRET,
      { expiresIn: "12h" }
    );

    return res.json({
      success: true,
      message: "Admin login successful!",
      token,
      admin: {
        id: admin.id,
        name: admin.name,
        email: admin.email,
        role: admin.role,
      },
    });
  } catch (err) {
    console.error("Admin Login Error:", err);
    return res.status(500).json({ success: false, message: "Internal server authentication error." });
  }
});

// Admin Me Route
app.get("/api/admin/me", authenticateAdmin, (req, res) => {
  res.json({ success: true, admin: (req as any).admin });
});

// Admin Logout Route
app.post("/api/admin/logout", authenticateAdmin, (req, res) => {
  const token = (req as any).adminToken;
  if (token) revokeToken(token);
  res.json({ success: true, message: "Logged out successfully." });
});

// Admin Refresh Token Route
app.post("/api/admin/refresh", authenticateAdmin, (req, res) => {
  const admin = (req as any).admin;
  const token = jwt.sign(
    { id: admin.id, email: admin.email, name: admin.name, role: admin.role },
    JWT_SECRET,
    { expiresIn: "12h" }
  );
  res.json({ success: true, token, admin });
});


// Admin Stats Route
app.get("/api/admin/stats", authenticateAdmin, async (_req, res) => {
  try {
    let totalRegistrations = 0;
    let totalContacts = 0;

    if (pool) {
      const [regRows]: any = await pool.query("SELECT COUNT(*) as count FROM registrations");
      totalRegistrations = regRows[0]?.count || 0;

      const [conRows]: any = await pool.query("SELECT COUNT(*) as count FROM contacts");
      totalContacts = conRows[0]?.count || 0;
    }

    res.json({
      success: true,
      stats: {
        totalRegistrations,
        totalContacts,
        activeLiveUsers: liveActiveUsers,
        serverUptime: Math.floor(process.uptime()),
        databaseStatus: "Connected (Hostinger MySQL u409108324_ETMedia)",
      },
    });
  } catch (err) {
    console.error("Admin Stats Error:", err);
    res.status(500).json({ success: false, message: "Failed to load dashboard stats." });
  }
});

// Admin Get All Event Registrations
app.get("/api/admin/registrations", authenticateAdmin, async (_req, res) => {
  try {
    if (!pool) return res.json({ success: true, registrations: [] });
    const [rows]: any = await pool.query("SELECT * FROM registrations ORDER BY created_at DESC");
    res.json({ success: true, registrations: rows });
  } catch (err) {
    console.error("Fetch Registrations Error:", err);
    res.status(500).json({ success: false, message: "Failed to fetch registrations." });
  }
});

// Admin Get All CMS Delegate Registrations (Separate Corporate Submissions)
app.get("/api/admin/delegate-registrations", authenticateAdmin, async (_req, res) => {
  try {
    if (!pool) return res.json({ success: true, delegateRegistrations: [] });
    const [rows]: any = await pool.query("SELECT * FROM delegate_registrations ORDER BY created_at DESC");
    res.json({ success: true, delegateRegistrations: rows });
  } catch (err) {
    console.error("Fetch CMS Delegate Registrations Error:", err);
    res.status(500).json({ success: false, message: "Failed to fetch delegate registrations." });
  }
});

// Admin Update Event Registration Status
app.patch("/api/admin/registrations/:id/status", authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;
    if (!status) {
      return res.status(400).json({ success: false, message: "Status is required." });
    }

    if (pool) {
      // 1. Ensure status column exists
      try {
        await pool.query("ALTER TABLE registrations ADD COLUMN status VARCHAR(50) DEFAULT 'Pending'");
      } catch (e) {
        // column may already exist, ignore
      }

      // 2. Update both status and payment_status safely
      const paymentStatusVal = status === "Confirmed" ? "Approved (Free Pass)" : "Pending";
      await pool.query(
        "UPDATE registrations SET status = ?, payment_status = CASE WHEN ? = 'Confirmed' AND (payment_status IS NULL OR payment_status = 'Pending') THEN 'Approved (Free Pass)' ELSE payment_status END WHERE id = ?",
        [status, status, id]
      );
    }
    res.json({ success: true, message: `Registration status updated to ${status} successfully.` });
  } catch (err: any) {
    console.error("Update Registration Status Error:", err);
    // Fallback: update payment_status if status column fails
    if (pool) {
      try {
        const { id } = req.params;
        const { status } = req.body;
        await pool.query("UPDATE registrations SET payment_status = ? WHERE id = ?", [status === "Confirmed" ? "Approved (Free Pass)" : "Pending", id]);
        return res.json({ success: true, message: `Registration status updated successfully.` });
      } catch (fallbackErr) {
        console.error("Fallback Update Status Error:", fallbackErr);
      }
    }
    res.status(500).json({ success: false, message: "Failed to update registration status." });
  }
});

// Admin Update CMS Delegate Registration Status
app.patch("/api/admin/delegate-registrations/:id/status", authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;
    if (!status) {
      return res.status(400).json({ success: false, message: "Status is required." });
    }

    if (pool) {
      try {
        await pool.query("ALTER TABLE delegate_registrations ADD COLUMN status VARCHAR(50) DEFAULT 'Pending'");
      } catch (e) {
        // column may already exist, ignore
      }
      await pool.query("UPDATE delegate_registrations SET status = ? WHERE id = ?", [status, id]);
    }
    res.json({ success: true, message: "Delegate registration status updated successfully." });
  } catch (err) {
    console.error("Update Delegate Registration Status Error:", err);
    res.status(500).json({ success: false, message: "Failed to update delegate registration status." });
  }
});

// Admin Grant Free Event Access & Send Confirmation Email
app.post("/api/admin/grant-access", authenticateAdmin, async (req, res) => {
  const {
    name,
    email,
    phone,
    organization,
    designation,
    city,
    country,
    registrationCategory,
    eventId,
    eventTitle,
    notes,
  } = req.body;

  if (!email || !name) {
    return res.status(400).json({ success: false, message: "Name and Email are required to grant access." });
  }

  if (!isValidEmail(email)) {
    return res.status(400).json({ success: false, message: "Please enter a valid official email address." });
  }

  if (!isValidName(name)) {
    return res.status(400).json({ success: false, message: "Please enter a valid Full Name." });
  }

  if (phone && phone !== "N/A" && !isValidPhone(phone)) {
    return res.status(400).json({ success: false, message: "Please enter a valid 10-digit mobile number." });
  }

  const effectiveFirstName = name.trim().split(" ")[0];
  const effectiveLastName = name.trim().split(" ").slice(1).join(" ");
  const effectivePhone = phone || "N/A";
  const effectiveOrg = organization || "VIP Guest / Partner";
  const effectiveDesig = designation || "Executive Pass Holder";
  const effectiveCategory = registrationCategory || "VIP Free Pass";
  const effectiveEventTitle = eventTitle || "India CFO Leadership Summit 2026";
  const effectiveEventId = eventId || "cfo-leadership-summit";

  const regId = `REG-VIP-${Date.now()}`;
  const newRegistration = {
    id: regId,
    name: name.trim(),
    first_name: effectiveFirstName,
    last_name: effectiveLastName,
    email: email.trim(),
    phone: effectivePhone,
    organization: effectiveOrg,
    designation: effectiveDesig,
    city: city || "Mumbai",
    country: country || "India",
    registration_category: effectiveCategory,
    registering_city: city || "Mumbai",
    referral_source: "Admin Granted Access",
    event_id: effectiveEventId,
    event_title: effectiveEventTitle,
    payment_status: "Approved (Free Pass)",
    payment_id: "ADMIN-COMPLIMENTARY-PASS",
    razorpay_order_id: null,
    payment_amount: 0,
    coupon_applied: notes || "Admin Free Pass",
    created_at: new Date().toISOString(),
  };

  try {
    if (pool) {
      await pool.query(
        `INSERT INTO registrations (
          id, name, first_name, last_name, email, phone, organization, designation, city, country, registration_category, registering_city, referral_source, event_id, event_title, payment_status, payment_id, razorpay_order_id, payment_amount, coupon_applied
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          regId,
          name.trim(),
          effectiveFirstName,
          effectiveLastName,
          email.trim(),
          effectivePhone,
          effectiveOrg,
          effectiveDesig,
          city || "Mumbai",
          country || "India",
          effectiveCategory,
          city || "Mumbai",
          "Admin Granted Access",
          effectiveEventId,
          effectiveEventTitle,
          "Approved (Free Pass)",
          "ADMIN-COMPLIMENTARY-PASS",
          null,
          0,
          notes || "Admin Free Pass",
        ]
      );
    }

    // REALTIME BROADCAST
    let totalCount = 1;
    if (pool) {
      const [rows]: any = await pool.query("SELECT COUNT(*) as count FROM registrations");
      totalCount = rows[0]?.count || 1;
    }

    io.to(ADMIN_ROOM).emit("new_registration", {
      registration: newRegistration,
      totalRegistrations: totalCount,
      message: `🎟️ Admin granted ${effectiveCategory} to ${name.trim()} for ${effectiveEventTitle}!`,
    });

    // AUTOMATED EMAIL CONFIRMATION WITH SCANNABLE QR CODE
    const emailSent = await sendRegistrationConfirmationEmail({
      registrationId: regId,
      firstName: effectiveFirstName,
      lastName: effectiveLastName,
      fullName: name.trim(),
      email: email.trim(),
      phone: effectivePhone,
      organization: effectiveOrg,
      designation: effectiveDesig,
      city: city || "Mumbai",
      country: country || "India",
      registrationCategory: effectiveCategory,
      registeringCity: city || "Mumbai",
      referralSource: "Admin Granted Access",
      eventId: effectiveEventId,
      eventTitle: effectiveEventTitle,
      paymentStatus: "Approved (Free Pass)",
      paymentId: "ADMIN-COMPLIMENTARY-PASS",
      paymentAmount: 0,
      couponApplied: notes || "Admin Free Pass",
      createdAt: newRegistration.created_at,
    });

    return res.status(201).json({
      success: true,
      message: emailSent
        ? `🎉 Access granted & ticket email sent to ${email}!`
        : `Access granted for ${email} (email delivery pending SMTP config).`,
      emailSent,
      data: newRegistration,
    });
  } catch (err: any) {
    console.error("Grant Access Error:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to grant access." });
  }
});

// Admin Resend / Send Registration Pass Email
async function handleAdminResendEmail(req: any, res: any) {
  const { id } = req.params;
  try {
    let reg: any = null;
    if (pool) {
      const [rows]: any = await pool.query("SELECT * FROM registrations WHERE id = ?", [id]);
      if (rows && rows.length > 0) {
        reg = rows[0];
      }
    }
    if (!reg) {
      return res.status(404).json({ success: false, message: "Registration not found." });
    }

    // Update status to Approved (Free Pass) if not already paid
    if (pool && (!reg.payment_status || reg.payment_status === "Pending")) {
      await pool.query("UPDATE registrations SET payment_status = 'Approved (Free Pass)' WHERE id = ?", [id]);
      reg.payment_status = "Approved (Free Pass)";
    }

    const emailSent = await sendRegistrationConfirmationEmail({
      registrationId: reg.id,
      firstName: reg.first_name || (reg.name ? reg.name.split(" ")[0] : "Delegate"),
      lastName: reg.last_name || "",
      fullName: reg.name,
      email: reg.email,
      phone: reg.phone,
      organization: reg.organization,
      designation: reg.designation,
      city: reg.city,
      country: reg.country,
      registrationCategory: reg.registration_category,
      registeringCity: reg.registering_city,
      referralSource: reg.referral_source,
      eventId: reg.event_id,
      eventTitle: reg.event_title,
      paymentStatus: reg.payment_status || "Approved (Free Pass)",
      paymentId: reg.payment_id || "ADMIN-CONFIRMED",
      paymentAmount: reg.payment_amount || 0,
      couponApplied: reg.coupon_applied,
      createdAt: reg.created_at,
    });

    return res.json({
      success: true,
      emailSent,
      message: emailSent
        ? `📧 Official delegate pass & invoice sent successfully to ${reg.email} and admin alerts dispatched!`
        : `Email dispatched (delivery queued).`,
    });
  } catch (err: any) {
    console.error("Send Registration Email Error:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to send email pass." });
  }
}

app.post("/api/admin/registrations/:id/send-email", authenticateAdmin, handleAdminResendEmail);
app.post("/api/admin/registrations/:id/resend-email", authenticateAdmin, handleAdminResendEmail);

// Admin recovery tool: re-check a stuck payment with Razorpay and confirm the registration if it is genuine.
// Body: { paymentId?: "pay_..." }. Without a payment id, the registration's saved payment / order is used.
// GET /api/admin/payment-gateway/check - read-only check that the server's Razorpay keys work
// (lists one order; creates nothing). Shows the mode and a masked key id, never the secret.
app.get("/api/admin/payment-gateway/check", authenticateAdmin, requireRole(FULL_ADMIN_ROLES), async (_req, res) => {
  const mode = razorpayKeyId.startsWith("rzp_live_") ? "live" : razorpayKeyId.startsWith("rzp_test_") ? "test" : "unknown";
  const maskedKeyId = razorpayKeyId ? `${razorpayKeyId.slice(0, 9)}…${razorpayKeyId.slice(-4)}` : "";
  if (!razorpayClient) {
    return res.json({
      success: true,
      ok: false,
      mode,
      keyId: maskedKeyId,
      message: "RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET are not set on the server, so online payments are off.",
    });
  }
  try {
    await razorpayClient.orders.all({ count: 1 });
    return res.json({ success: true, ok: true, mode, keyId: maskedKeyId, message: `Razorpay is connected (${mode} mode).` });
  } catch (err: any) {
    const info = razorpayErrorInfo(err);
    return res.json({
      success: true,
      ok: false,
      mode,
      keyId: maskedKeyId,
      message: info.isAuth
        ? "Razorpay rejected the server's keys (authentication failed). Check RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in the hosting environment: both from the same Razorpay account and mode, no quotes or spaces, then restart the app."
        : `Razorpay error: ${info.description}`,
    });
  }
});

app.post("/api/admin/registrations/:id/reverify-payment", authenticateAdmin, requireRole(FULL_ADMIN_ROLES), async (req, res) => {
  try {
    if (!razorpayClient) {
      return res.status(503).json({ success: false, message: "Razorpay keys are not configured on the server (check RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET)." });
    }
    const reg: any = await getRegistrationById(req.params.id);
    if (!reg) return res.status(404).json({ success: false, message: "Registration not found." });
    if (isPaidOrConfirmed(reg)) {
      return res.json({ success: true, status: "already_confirmed", message: "This registration is already confirmed." });
    }

    let paymentId = String(req.body?.paymentId || "").trim();
    if (!paymentId && typeof reg.payment_id === "string" && reg.payment_id.startsWith("pay_")) paymentId = reg.payment_id;
    // Look for a successful payment on the saved order
    if (!paymentId && typeof reg.razorpay_order_id === "string" && reg.razorpay_order_id.startsWith("order_")) {
      try {
        const list: any = await razorpayClient.orders.fetchPayments(reg.razorpay_order_id);
        const good = (list?.items || []).find((p: any) => p.status === "captured" || p.status === "authorized");
        if (good) paymentId = good.id;
      } catch {
        /* fall through to the error below */
      }
    }
    if (!paymentId.startsWith("pay_")) {
      return res.status(400).json({ success: false, message: "Enter the Razorpay Payment ID (starts with pay_) from the Razorpay dashboard or the payment e-mail." });
    }

    const check = await verifyRazorpayPaymentServerSide(paymentId, null, reg.id);
    if (!check.ok) {
      return res.status(400).json({ success: false, message: check.reason || "Razorpay could not confirm this payment." });
    }
    const result = await confirmRegistrationFromRazorpay(reg.id, paymentId, check.orderId || null, check.amount, "admin-reverify");
    return res.status(result.ok ? 200 : 400).json({ success: result.ok, status: result.status, message: result.message, emailSent: result.emailSent });
  } catch (err: any) {
    console.error("[Admin] Re-verify payment error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to re-verify payment." });
  }
});

// Admin Delete Single Event Registration
app.delete("/api/admin/registrations/:id", authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    if (!id) {
      return res.status(400).json({ success: false, message: "Registration ID is required." });
    }
    if (pool) {
      await pool.query("DELETE FROM registrations WHERE id = ?", [id]);
      try {
        await pool.query("DELETE FROM delegate_registrations WHERE id = ?", [id]);
      } catch (ignored) {}
    }
    try {
      io.to(ADMIN_ROOM).emit("registration_deleted", { id });
    } catch (e) {}
    res.json({ success: true, message: "Registration deleted successfully." });
  } catch (err) {
    console.error("Delete Registration Error:", err);
    res.status(500).json({ success: false, message: "Failed to delete registration." });
  }
});

// Admin Bulk Delete Event Registrations
app.post("/api/admin/registrations/bulk-delete", authenticateAdmin, async (req, res) => {
  try {
    const { ids } = req.body;
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ success: false, message: "Please provide an array of registration IDs to delete." });
    }
    if (pool) {
      const placeholders = ids.map(() => "?").join(",");
      await pool.query(`DELETE FROM registrations WHERE id IN (${placeholders})`, ids);
      try {
        await pool.query(`DELETE FROM delegate_registrations WHERE id IN (${placeholders})`, ids);
      } catch (ignored) {}
    }
    try {
      io.to(ADMIN_ROOM).emit("registrations_bulk_deleted", { ids });
    } catch (e) {}
    res.json({ success: true, message: `Successfully deleted ${ids.length} registration(s).` });
  } catch (err) {
    console.error("Bulk Delete Registrations Error:", err);
    res.status(500).json({ success: false, message: "Failed to bulk delete registrations." });
  }
});

// Admin Get All Contacts
app.get("/api/admin/contacts", authenticateAdmin, async (_req, res) => {
  try {
    if (!pool) return res.json({ success: true, contacts: [] });
    const [rows]: any = await pool.query("SELECT * FROM contacts ORDER BY created_at DESC");
    res.json({ success: true, contacts: rows });
  } catch (err) {
    console.error("Fetch Contacts Error:", err);
    res.status(500).json({ success: false, message: "Failed to fetch contacts." });
  }
});

// Admin Update Contact Status
app.patch("/api/admin/contacts/:id/status", authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;
    if (pool) {
      await pool.query("UPDATE contacts SET status = ? WHERE id = ?", [status, id]);
    }
    res.json({ success: true, message: "Contact status updated successfully." });
  } catch (err) {
    console.error("Update Contact Status Error:", err);
    res.status(500).json({ success: false, message: "Failed to update contact status." });
  }
});

// Admin Delete Contact Submission
app.delete("/api/admin/contacts/:id", authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    if (pool) {
      await pool.query("DELETE FROM contacts WHERE id = ?", [id]);
    }
    res.json({ success: true, message: "Contact message deleted successfully." });
  } catch (err) {
    console.error("Delete Contact Error:", err);
    res.status(500).json({ success: false, message: "Failed to delete contact message." });
  }
});

// 0. Image File Upload Handler (Permanently Stored in MySQL uploaded_media Table)
app.post("/api/admin/upload", authenticateAdmin, async (req, res) => {
  const { imageBase64, filename } = req.body;
  if (!imageBase64) {
    return res.status(400).json({ success: false, message: "No image data provided." });
  }

  try {
    const media = await saveBase64MediaToDb(imageBase64, filename);
    return res.json({
      success: true,
      id: media.id,
      url: media.url,
      mime_type: media.mime_type,
      message: "Image permanently stored in database!",
    });
  } catch (err: any) {
    console.error("Upload error:", err);
    return res.status(500).json({ success: false, message: "Failed to process image data." });
  }
});

// 1. Get all events for admin (including drafts & published)
app.get("/api/admin/events", authenticateAdmin, async (_req, res) => {
  try {
    if (!pool) return res.json({ success: true, events: [] });
    await ensureEventsTable();
    const [rows]: any = await pool.query("SELECT * FROM events ORDER BY created_at DESC");
    res.json({ success: true, events: rows });
  } catch (err) {
    console.error("Admin Fetch Events Error:", err);
    res.status(500).json({ success: false, message: "Failed to fetch events." });
  }
});

// ==========================================
// EVENT PAYMENTS MANAGEMENT API ENDPOINTS
// ==========================================

// 1. Get all event payment configurations for admin
app.get("/api/admin/event-payments", authenticateAdmin, async (_req, res) => {
  try {
    if (!pool) return res.json({ success: true, payments: [] });
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    await ensureEventPaymentsTable();
    const [rows]: any = await pool.query(`
      SELECT p.*, e.title as event_title, e.category as event_category, e.city as event_city, e.date as event_date, e.image as event_image, e.slug as event_slug
      FROM event_payment_settings p
      LEFT JOIN events e ON (p.event_id = e.id OR p.event_id = e.slug)
      GROUP BY p.id, p.event_id
      ORDER BY p.updated_at DESC
    `);
    
    // Deduplicate by event identification to ensure no event is returned twice
    const uniqueMap = new Map();
    (rows || []).forEach((row: any) => {
      const key = (row.event_slug && row.event_slug.trim())
        ? row.event_slug.trim().toLowerCase()
        : (row.event_title && row.event_title.trim())
        ? row.event_title.trim().toLowerCase()
        : (row.event_id && row.event_id.trim())
        ? row.event_id.trim().toLowerCase()
        : row.id;
      if (key && !uniqueMap.has(key)) {
        uniqueMap.set(key, row);
      }
    });

    res.json({ success: true, payments: Array.from(uniqueMap.values()) });
  } catch (err) {
    console.error("Admin Fetch Event Payments Error:", err);
    res.status(500).json({ success: false, message: "Failed to fetch event payment settings." });
  }
});

// 2. Create / Upsert Event Payment Config
app.post("/api/admin/event-payments", authenticateAdmin, async (req, res) => {
  const {
    event_id,
    event_title,
    event_slug,
    registration_fee,
    currency,
    gst_percentage,
    gst_included,
    platform_fee,
    convenience_fee,
    registration_type_prices,
    pricing_plans,
    early_bird_enabled,
    early_bird_price,
    early_bird_start_date,
    early_bird_end_date,
    special_prices,
    total_seats,
    available_seats,
    reserved_seats,
    vip_seats,
    speaker_seats,
    sponsor_seats,
    coupons_enabled,
    coupons,
    payment_required,
    online_payment_enabled,
    offline_payment_enabled,
    free_registration_allowed,
    auto_close_seats_full,
    registration_open_date,
    registration_close_date,
    event_start_date,
    event_end_date,
    payment_status,
  } = req.body;

  if (!event_id) {
    return res.status(400).json({ success: false, message: "Event Selection is required." });
  }

  const id = req.body.id || `PAY-${event_id}`;
  const regTypePricesStr = typeof registration_type_prices === "string" ? registration_type_prices : JSON.stringify(registration_type_prices || {});
  const pricingPlansStr = typeof pricing_plans === "string" ? pricing_plans : JSON.stringify(pricing_plans || []);
  const specialPricesStr = typeof special_prices === "string" ? special_prices : JSON.stringify(special_prices || {});
  const couponsStr = typeof coupons === "string" ? coupons : JSON.stringify(coupons || []);

  try {
    if (pool) {
      const savedId = await upsertEventPaymentSettings(req.body);
      return res.json({ success: true, id: savedId, message: "Event payment settings saved successfully!" });
    }
    return res.json({ success: true, id: `PAY-${event_id}`, message: "Event payment settings saved (in-memory)." });
  } catch (err: any) {
    console.error("Save Event Payment Error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to save event payment settings." });
  }
});

// Helper for upserting event payment settings
async function upsertEventPaymentSettings(data: any) {
  const event_id = data.event_id || data.id;
  if (!event_id) throw new Error("Event selection is required");

  let event_slug = data.event_slug || "";
  let event_title = data.event_title || "";
  if (pool && (!event_slug || !event_title)) {
    try {
      const [evRows]: any = await pool.query("SELECT id, title, slug FROM events WHERE id = ? OR slug = ?", [event_id, event_id]);
      if (evRows && evRows.length > 0) {
        if (!event_slug) event_slug = evRows[0].slug || evRows[0].id;
        if (!event_title) event_title = evRows[0].title || "";
      }
    } catch (_) {}
  }
  if (!event_slug) event_slug = event_id;
  if (!event_title) event_title = data.event_title || event_id;

  const id = data.id || `PAY-${event_id}`;
  const regTypePricesStr = typeof data.registration_type_prices === "string" ? data.registration_type_prices : JSON.stringify(data.registration_type_prices || {});
  const pricingPlansStr = typeof data.pricing_plans === "string" ? data.pricing_plans : JSON.stringify(data.pricing_plans || []);
  const specialPricesStr = typeof data.special_prices === "string" ? data.special_prices : JSON.stringify(data.special_prices || {});
  const couponsStr = typeof data.coupons === "string" ? data.coupons : JSON.stringify(data.coupons || []);
  const awardCatsStr = typeof data.award_categories === "string" ? data.award_categories : JSON.stringify(data.award_categories || []);
  const rawTeam = data.team_award_categories || data.award_team_categories;
  const teamAwardCatsStr = typeof rawTeam === "string" ? rawTeam : JSON.stringify(rawTeam || []);
  const awardTeamCatsStr = teamAwardCatsStr;
  const orgAwardCatsStr = typeof data.org_award_categories === "string" ? data.org_award_categories : JSON.stringify(data.org_award_categories || []);
  const awardNomEnabled = data.award_nomination_enabled !== undefined ? (data.award_nomination_enabled ? 1 : 0) : 0;
  const awardNomFee = (data.award_nomination_fee !== undefined && data.award_nomination_fee !== null) ? Number(data.award_nomination_fee) : 0;
  const freeAwardEnabled = data.free_award_nomination_enabled !== undefined ? (data.free_award_nomination_enabled ? 1 : 0) : 1;
  const freeAwardFee = (data.free_award_nomination_fee !== undefined && data.free_award_nomination_fee !== null) ? Number(data.free_award_nomination_fee) : 0;

  const teamNomEnabled = data.team_award_nomination_enabled !== undefined ? (data.team_award_nomination_enabled ? 1 : 0) : 0;
  const teamNomFee = (data.team_award_nomination_fee !== undefined && data.team_award_nomination_fee !== null) ? Number(data.team_award_nomination_fee) : 0;
  const freeTeamEnabled = data.free_team_award_nomination_enabled !== undefined ? (data.free_team_award_nomination_enabled ? 1 : 0) : 1;
  const freeTeamFee = (data.free_team_award_nomination_fee !== undefined && data.free_team_award_nomination_fee !== null) ? Number(data.free_team_award_nomination_fee) : 0;

  const orgNomEnabled = data.org_award_nomination_enabled !== undefined ? (data.org_award_nomination_enabled ? 1 : 0) : 0;
  const orgNomFee = (data.org_award_nomination_fee !== undefined && data.org_award_nomination_fee !== null) ? Number(data.org_award_nomination_fee) : 0;
  const freeOrgEnabled = data.free_org_award_nomination_enabled !== undefined ? (data.free_org_award_nomination_enabled ? 1 : 0) : 1;
  const freeOrgFee = (data.free_org_award_nomination_fee !== undefined && data.free_org_award_nomination_fee !== null) ? Number(data.free_org_award_nomination_fee) : 0;

  const posterEnabled = data.attending_poster_enabled !== undefined ? (data.attending_poster_enabled ? 1 : 0) : 1;
  const posterWhatsapp = data.attending_poster_whatsapp || "+91 94930 87788";

  await ensureEventPaymentsTable();

  // Also sync pricing_plans to events table
  try {
    await pool.query("UPDATE events SET pricing_plans = ? WHERE id = ? OR slug = ?", [pricingPlansStr, event_id, event_slug]);
  } catch (_) {}

  // Safely check existing row by event_id, event_slug, or id
  let existingRows: any[] = [];
  try {
    const [rows]: any = await pool.query("SELECT * FROM event_payment_settings WHERE event_id = ? OR event_slug = ? OR id = ?", [event_id, event_slug, id]);
    existingRows = rows || [];
  } catch (err) {
    try {
      const [rows]: any = await pool.query("SELECT * FROM event_payment_settings WHERE event_id = ?", [event_id]);
      existingRows = rows || [];
    } catch (e) {
      existingRows = [];
    }
  }

  const showInvoiceToUser = data.show_invoice_to_user !== undefined ? (Number(data.show_invoice_to_user) ? 1 : 0) : 1;

  if (existingRows && existingRows.length > 0) {
    const targetKey = existingRows[0].id || existingRows[0].event_id || id;
    const targetEventId = existingRows[0].event_id || event_id;

    try {
      await pool.query(
        `UPDATE event_payment_settings SET
          id = ?, event_id = ?, event_title = ?, event_slug = ?, registration_fee = ?, currency = ?, gst_percentage = ?, gst_included = ?,
          platform_fee = ?, convenience_fee = ?, registration_type_prices = ?, pricing_plans = ?, early_bird_enabled = ?,
          early_bird_price = ?, early_bird_start_date = ?, early_bird_end_date = ?, special_prices = ?, total_seats = ?,
          available_seats = ?, reserved_seats = ?, vip_seats = ?, speaker_seats = ?, sponsor_seats = ?, coupons_enabled = ?,
          coupons = ?, payment_required = ?, online_payment_enabled = ?, offline_payment_enabled = ?,
          free_registration_allowed = ?, auto_close_seats_full = ?, registration_open_date = ?, registration_close_date = ?,
          event_start_date = ?, event_end_date = ?, payment_status = ?,
          award_nomination_enabled = ?, award_nomination_fee = ?,
          free_award_nomination_enabled = ?, free_award_nomination_fee = ?,
          award_categories = ?, award_team_categories = ?,
          team_award_nomination_enabled = ?, team_award_nomination_fee = ?,
          free_team_award_nomination_enabled = ?, free_team_award_nomination_fee = ?,
          team_award_categories = ?,
          org_award_nomination_enabled = ?, org_award_nomination_fee = ?,
          free_org_award_nomination_enabled = ?, free_org_award_nomination_fee = ?,
          org_award_categories = ?,
          attending_poster_enabled = ?, attending_poster_whatsapp = ?,
          show_invoice_to_user = ?
        WHERE event_id = ? OR id = ?`,
        [
          id, event_id, event_title, event_slug, data.registration_fee || 0, data.currency || "INR",
          data.gst_percentage || 18, data.gst_included ? 1 : 0, data.platform_fee || 0, data.convenience_fee || 0,
          regTypePricesStr, pricingPlansStr, data.early_bird_enabled ? 1 : 0, data.early_bird_price || 0,
          data.early_bird_start_date || "", data.early_bird_end_date || "", specialPricesStr, data.total_seats || 100,
          data.available_seats || 100, data.reserved_seats || 0, data.vip_seats || 0, data.speaker_seats || 0,
          data.sponsor_seats || 0, data.coupons_enabled ? 1 : 0, couponsStr, data.payment_required ? 1 : 0,
          data.online_payment_enabled ? 1 : 0, data.offline_payment_enabled ? 1 : 0, data.free_registration_allowed ? 1 : 0,
          data.auto_close_seats_full ? 1 : 0, data.registration_open_date || "", data.registration_close_date || "",
          data.event_start_date || "", data.event_end_date || "", data.payment_status || "Enabled",
          awardNomEnabled, awardNomFee,
          freeAwardEnabled, freeAwardFee,
          awardCatsStr, awardTeamCatsStr,
          teamNomEnabled, teamNomFee,
          freeTeamEnabled, freeTeamFee,
          teamAwardCatsStr,
          orgNomEnabled, orgNomFee,
          freeOrgEnabled, freeOrgFee,
          orgAwardCatsStr,
          posterEnabled, posterWhatsapp,
          showInvoiceToUser,
          targetEventId, targetKey
        ]
      );
    } catch (updErr) {
      await pool.query(
        `UPDATE event_payment_settings SET
          event_id = ?, event_title = ?, event_slug = ?, registration_fee = ?, currency = ?, gst_percentage = ?, gst_included = ?,
          platform_fee = ?, convenience_fee = ?, registration_type_prices = ?, pricing_plans = ?, early_bird_enabled = ?,
          early_bird_price = ?, early_bird_start_date = ?, early_bird_end_date = ?, special_prices = ?, total_seats = ?,
          available_seats = ?, reserved_seats = ?, vip_seats = ?, speaker_seats = ?, sponsor_seats = ?, coupons_enabled = ?,
          coupons = ?, payment_required = ?, online_payment_enabled = ?, offline_payment_enabled = ?,
          free_registration_allowed = ?, auto_close_seats_full = ?, registration_open_date = ?, registration_close_date = ?,
          event_start_date = ?, event_end_date = ?, payment_status = ?,
          award_nomination_enabled = ?, award_nomination_fee = ?,
          free_award_nomination_enabled = ?, free_award_nomination_fee = ?,
          award_categories = ?, award_team_categories = ?,
          team_award_nomination_enabled = ?, team_award_nomination_fee = ?,
          free_team_award_nomination_enabled = ?, free_team_award_nomination_fee = ?,
          team_award_categories = ?,
          org_award_nomination_enabled = ?, org_award_nomination_fee = ?,
          free_org_award_nomination_enabled = ?, free_org_award_nomination_fee = ?,
          org_award_categories = ?,
          attending_poster_enabled = ?, attending_poster_whatsapp = ?,
          show_invoice_to_user = ?
        WHERE event_id = ?`,
        [
          event_id, event_title, event_slug, data.registration_fee || 0, data.currency || "INR",
          data.gst_percentage || 18, data.gst_included ? 1 : 0, data.platform_fee || 0, data.convenience_fee || 0,
          regTypePricesStr, pricingPlansStr, data.early_bird_enabled ? 1 : 0, data.early_bird_price || 0,
          data.early_bird_start_date || "", data.early_bird_end_date || "", specialPricesStr, data.total_seats || 100,
          data.available_seats || 100, data.reserved_seats || 0, data.vip_seats || 0, data.speaker_seats || 0,
          data.sponsor_seats || 0, data.coupons_enabled ? 1 : 0, couponsStr, data.payment_required ? 1 : 0,
          data.online_payment_enabled ? 1 : 0, data.offline_payment_enabled ? 1 : 0, data.free_registration_allowed ? 1 : 0,
          data.auto_close_seats_full ? 1 : 0, data.registration_open_date || "", data.registration_close_date || "",
          data.event_start_date || "", data.event_end_date || "", data.payment_status || "Enabled",
          awardNomEnabled, awardNomFee,
          freeAwardEnabled, freeAwardFee,
          awardCatsStr, awardTeamCatsStr,
          teamNomEnabled, teamNomFee,
          freeTeamEnabled, freeTeamFee,
          teamAwardCatsStr,
          orgNomEnabled, orgNomFee,
          freeOrgEnabled, freeOrgFee,
          orgAwardCatsStr,
          posterEnabled, posterWhatsapp,
          showInvoiceToUser,
          targetEventId
        ]
      );
    }
    invalidateFastCache("event_payment_");
    invalidateFastCache("events_");
    try {
      if (pool) {
        const [savedRows]: any = await pool.query("SELECT * FROM event_payment_settings WHERE id = ? OR event_id = ? LIMIT 1", [id, event_id]);
        if (savedRows && savedRows.length > 0) {
          io.emit("event_payment_updated", {
            event_id,
            event_slug,
            payment: publicPaymentSettings(savedRows[0]),
          });
          io.emit("event_updated", { id: event_id, slug: event_slug });
        }
      }
    } catch (wsErr) {
      console.warn("[Socket.IO] Broadcast event_payment_updated error:", wsErr);
    }
    return id;
  } else {
    try {
      await pool.query(
        `INSERT INTO event_payment_settings (
          id, event_id, event_title, event_slug, registration_fee, currency, gst_percentage, gst_included,
          platform_fee, convenience_fee, registration_type_prices, pricing_plans, early_bird_enabled, early_bird_price,
          early_bird_start_date, early_bird_end_date, special_prices, total_seats, available_seats,
          reserved_seats, vip_seats, speaker_seats, sponsor_seats, coupons_enabled, coupons, payment_required,
          online_payment_enabled, offline_payment_enabled, free_registration_allowed, auto_close_seats_full,
          registration_open_date, registration_close_date, event_start_date, event_end_date, payment_status,
          award_nomination_enabled, award_nomination_fee,
          free_award_nomination_enabled, free_award_nomination_fee,
          award_categories, award_team_categories,
          team_award_nomination_enabled, team_award_nomination_fee,
          free_team_award_nomination_enabled, free_team_award_nomination_fee,
          team_award_categories,
          org_award_nomination_enabled, org_award_nomination_fee,
          free_org_award_nomination_enabled, free_org_award_nomination_fee,
          org_award_categories,
          attending_poster_enabled, attending_poster_whatsapp,
          show_invoice_to_user
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id, event_id, event_title, event_slug, data.registration_fee || 0, data.currency || "INR",
          data.gst_percentage || 18, data.gst_included ? 1 : 0, data.platform_fee || 0, data.convenience_fee || 0,
          regTypePricesStr, pricingPlansStr, data.early_bird_enabled ? 1 : 0, data.early_bird_price || 0,
          data.early_bird_start_date || "", data.early_bird_end_date || "", specialPricesStr, data.total_seats || 100,
          data.available_seats || 100, data.reserved_seats || 0, data.vip_seats || 0, data.speaker_seats || 0,
          data.sponsor_seats || 0, data.coupons_enabled ? 1 : 0, couponsStr, data.payment_required ? 1 : 0,
          data.online_payment_enabled ? 1 : 0, data.offline_payment_enabled ? 1 : 0, data.free_registration_allowed ? 1 : 0,
          data.auto_close_seats_full ? 1 : 0, data.registration_open_date || "", data.registration_close_date || "",
          data.event_start_date || "", data.event_end_date || "", data.payment_status || "Enabled",
          awardNomEnabled, awardNomFee,
          freeAwardEnabled, freeAwardFee,
          awardCatsStr, awardTeamCatsStr,
          teamNomEnabled, teamNomFee,
          freeTeamEnabled, freeTeamFee,
          teamAwardCatsStr,
          orgNomEnabled, orgNomFee,
          freeOrgEnabled, freeOrgFee,
          orgAwardCatsStr,
          posterEnabled, posterWhatsapp,
          showInvoiceToUser
        ]
      );
    } catch (insErr) {
      await pool.query(
        `INSERT INTO event_payment_settings (
          event_id, event_title, event_slug, registration_fee, currency, gst_percentage, gst_included,
          platform_fee, convenience_fee, registration_type_prices, pricing_plans, early_bird_enabled, early_bird_price,
          early_bird_start_date, early_bird_end_date, special_prices, total_seats, available_seats,
          reserved_seats, vip_seats, speaker_seats, sponsor_seats, coupons_enabled, coupons, payment_required,
          online_payment_enabled, offline_payment_enabled, free_registration_allowed, auto_close_seats_full,
          registration_open_date, registration_close_date, event_start_date, event_end_date, payment_status,
          award_nomination_enabled, award_nomination_fee,
          free_award_nomination_enabled, free_award_nomination_fee,
          award_categories, award_team_categories,
          team_award_nomination_enabled, team_award_nomination_fee,
          free_team_award_nomination_enabled, free_team_award_nomination_fee,
          team_award_categories,
          org_award_nomination_enabled, org_award_nomination_fee,
          free_org_award_nomination_enabled, free_org_award_nomination_fee,
          org_award_categories,
          attending_poster_enabled, attending_poster_whatsapp,
          show_invoice_to_user
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          event_id, event_title, event_slug, data.registration_fee || 0, data.currency || "INR",
          data.gst_percentage || 18, data.gst_included ? 1 : 0, data.platform_fee || 0, data.convenience_fee || 0,
          regTypePricesStr, pricingPlansStr, data.early_bird_enabled ? 1 : 0, data.early_bird_price || 0,
          data.early_bird_start_date || "", data.early_bird_end_date || "", specialPricesStr, data.total_seats || 100,
          data.available_seats || 100, data.reserved_seats || 0, data.vip_seats || 0, data.speaker_seats || 0,
          data.sponsor_seats || 0, data.coupons_enabled ? 1 : 0, couponsStr, data.payment_required ? 1 : 0,
          data.online_payment_enabled ? 1 : 0, data.offline_payment_enabled ? 1 : 0, data.free_registration_allowed ? 1 : 0,
          data.auto_close_seats_full ? 1 : 0, data.registration_open_date || "", data.registration_close_date || "",
          data.event_start_date || "", data.event_end_date || "", data.payment_status || "Enabled",
          awardNomEnabled, awardNomFee,
          freeAwardEnabled, freeAwardFee,
          awardCatsStr, awardTeamCatsStr,
          teamNomEnabled, teamNomFee,
          freeTeamEnabled, freeTeamFee,
          teamAwardCatsStr,
          orgNomEnabled, orgNomFee,
          freeOrgEnabled, freeOrgFee,
          orgAwardCatsStr,
          posterEnabled, posterWhatsapp,
          showInvoiceToUser
        ]
      );
    }
    invalidateFastCache("event_payment_");
    invalidateFastCache("events_");
    try {
      if (pool) {
        const [savedRows]: any = await pool.query("SELECT * FROM event_payment_settings WHERE id = ? OR event_id = ? LIMIT 1", [id, event_id]);
        if (savedRows && savedRows.length > 0) {
          io.emit("event_payment_updated", {
            event_id,
            event_slug,
            payment: publicPaymentSettings(savedRows[0]),
          });
          io.emit("event_updated", { id: event_id, slug: event_slug });
        }
      }
    } catch (wsErr) {
      console.warn("[Socket.IO] Broadcast event_payment_updated error:", wsErr);
    }
    return id;
  }
}

// 3. Update Event Payment Config
app.put("/api/admin/event-payments/:id", authenticateAdmin, async (req, res) => {
  try {
    if (pool) {
      const savedId = await upsertEventPaymentSettings({ ...req.body, id: req.params.id });
      return res.json({ success: true, id: savedId, message: "Event payment settings updated successfully!" });
    }
    return res.json({ success: true, message: "Event payment settings updated (in-memory)." });
  } catch (err: any) {
    console.error("Update Event Payment Error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to update event payment settings." });
  }
});

// 4. Delete Event Payment Config
app.delete("/api/admin/event-payments/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    if (pool) {
      await pool.query("DELETE FROM event_payment_settings WHERE id = ? OR event_id = ?", [id, id]);
      invalidateFastCache("event_payment_");
      invalidateFastCache("events_");
      io.emit("event_payment_deleted", { id });
      io.emit("event_payment_updated", { id, deleted: true });
      res.json({ success: true, message: "Payment configuration deleted successfully!" });
    }
  } catch (err) {
    console.error("Delete Event Payment Error:", err);
    res.status(500).json({ success: false, message: "Failed to delete payment configuration." });
  }
});

// 5. Bulk Payment Operations
app.post("/api/admin/event-payments/bulk", authenticateAdmin, async (req, res) => {
  const { action, ids, gst_percentage } = req.body;
  if (!ids || !Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ success: false, message: "No event payment IDs selected." });
  }
  try {
    if (pool) {
      if (action === "enable") {
        await pool.query("UPDATE event_payment_settings SET payment_status = 'Enabled' WHERE id IN (?) OR event_id IN (?)", [ids, ids]);
      } else if (action === "disable") {
        await pool.query("UPDATE event_payment_settings SET payment_status = 'Disabled' WHERE id IN (?) OR event_id IN (?)", [ids, ids]);
      } else if (action === "update_gst" && gst_percentage !== undefined) {
        await pool.query("UPDATE event_payment_settings SET gst_percentage = ? WHERE id IN (?) OR event_id IN (?)", [gst_percentage, ids, ids]);
      } else if (action === "delete") {
        await pool.query("DELETE FROM event_payment_settings WHERE id IN (?) OR event_id IN (?)", [ids, ids]);
      }
      invalidateFastCache("event_payment_");
      invalidateFastCache("events_");
      io.emit("event_payment_updated", { action, ids });
      res.json({ success: true, message: `Bulk action '${action}' completed successfully!` });
    }
  } catch (err) {
    console.error("Bulk Payment Action Error:", err);
    res.status(500).json({ success: false, message: "Failed to execute bulk payment action." });
  }
});

// 6. Public Endpoint: Get Payment Config by Event ID or Slug (Cached & Hash-Resilient)
app.get("/api/event-payments/event/:eventId", async (req, res) => {
  const { eventId } = req.params;
  const isNoCache = req.query._t !== undefined || req.headers["cache-control"] === "no-cache";
  const cacheKey = `event_payment_${eventId}`;
  if (!isNoCache) {
    const cached = getFastCache(cacheKey);
    if (cached) {
      return res.json(cached);
    }
  }

  try {
    if (pool) {
      const cleanEventId = eventId.replace(/-\d+$/, "");
      const [rows]: any = await pool.query(
        "SELECT * FROM event_payment_settings WHERE event_id = ? OR event_slug = ? OR event_id = ? OR event_slug = ? OR event_slug LIKE ? LIMIT 1",
        [eventId, eventId, cleanEventId, cleanEventId, `${cleanEventId}%`]
      );
      if (rows.length > 0) {
        const payment = publicPaymentSettings(rows[0]);
        const status = String(payment.payment_status || "Enabled").toLowerCase();
        const isPublished = status === "enabled" || status === "published";
        const result = isPublished
          ? { success: true, pricingAvailable: true, payment }
          : { success: true, pricingAvailable: false, payment: null, message: "Pricing for this event is in Draft mode." };
        if (!isNoCache) {
          setFastCache(cacheKey, result, 60);
        }
        res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
        return res.json(result);
      }
    }
    const notFoundResult = {
      success: true,
      pricingAvailable: false,
      payment: null,
      message: "Pricing not configured for this event in Admin Dashboard.",
    };
    if (!isNoCache) {
      setFastCache(cacheKey, notFoundResult, 60);
    }
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    return res.json(notFoundResult);
  } catch (err) {
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    return res.json({ success: true, pricingAvailable: false, payment: null });
  }
});

// 2. Create new event
app.post("/api/admin/events", authenticateAdmin, async (req, res) => {
  await processEventMediaFields(req.body);
  const {
    title,
    category,
    date,
    time,
    city,
    venue,
    locations,
    description,
    full_description,
    about_content,
    image,
    about_image,
    speakers,
    status,
    is_featured,
    speakers_list,
    zura_list,
    sponsors_list,
    gallery_list,
    agenda_list,
    map_url,
    venue_address,
    delegates_count,
    speakers_count,
    sponsors_count,
    allow_paid_registration,
    allow_free_registration,
    show_pricing,
    terms_id,
  } = req.body;

  if (!title || !category || !date || !city || !description) {
    return res.status(400).json({ success: false, message: "Title, category, date, city, and description are required." });
  }

  const id = `EVT-${Date.now()}`;
  const rawSlug = req.body.slug || title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  const slug = `${rawSlug}-${Date.now().toString().slice(-4)}`;
  const locationsStr = typeof locations === "string" ? locations : JSON.stringify(locations || []);

  const speakersListStr = typeof speakers_list === "string" ? speakers_list : JSON.stringify(speakers_list || []);
  const zuraListStr = typeof zura_list === "string" ? zura_list : JSON.stringify(zura_list || []);
  const sponsorsListStr = typeof sponsors_list === "string" ? sponsors_list : JSON.stringify(sponsors_list || []);
  const galleryListStr = typeof gallery_list === "string" ? gallery_list : JSON.stringify(gallery_list || []);
  const agendaListStr = typeof agenda_list === "string" ? agenda_list : JSON.stringify(agenda_list || []);

  const effectiveDelegatesCount = delegates_count || "500+";
  const effectiveSpeakersCount = speakers_count || `${speakers || 30}+`;
  const effectiveSponsorsCount = sponsors_count || "25+";
  const allowPaid = allow_paid_registration !== undefined ? (allow_paid_registration ? 1 : 0) : 1;
  const allowFree = allow_free_registration !== undefined ? (allow_free_registration ? 1 : 0) : 1;
  const showPricing = show_pricing !== undefined ? (show_pricing ? 1 : 0) : 1;

  try {
    if (pool) {
      await ensureEventsTable();
      await pool.query(
        `INSERT INTO events (
          id, slug, title, category, date, time, city, venue, locations, description, full_description, about_content, image, about_image, speakers, status, is_featured, speakers_list, zura_list, sponsors_list, gallery_list, agenda_list, map_url, venue_address, delegates_count, speakers_count, sponsors_count, allow_paid_registration, allow_free_registration, show_pricing, terms_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          slug,
          title,
          category,
          date,
          time || "09:00 AM — 06:00 PM",
          city,
          venue || `${city} Main Convention Center`,
          locationsStr,
          description,
          full_description || description,
          about_content || full_description || description,
          image || "/assets/event-cfo-BjslOJNi.jpg",
          about_image || "",
          speakers || 20,
          status || "published",
          is_featured ? 1 : 0,
          speakersListStr,
          zuraListStr,
          sponsorsListStr,
          galleryListStr,
          agendaListStr,
          map_url || "",
          venue_address || `${venue}, ${city}`,
          effectiveDelegatesCount,
          effectiveSpeakersCount,
          effectiveSponsorsCount,
          allowPaid,
          allowFree,
          showPricing,
          terms_id || null,
        ]
      );
    }

    const newEvent = {
      id,
      slug,
      title,
      category,
      date,
      time,
      city,
      venue,
      locations: locationsStr,
      description,
      full_description,
      about_content: about_content || full_description || description,
      image,
      about_image: about_image || "",
      speakers,
      status,
      is_featured,
      speakers_list: speakersListStr,
      zura_list: zuraListStr,
      sponsors_list: sponsorsListStr,
      gallery_list: galleryListStr,
      agenda_list: agendaListStr,
      map_url,
      venue_address,
      delegates_count: effectiveDelegatesCount,
      speakers_count: effectiveSpeakersCount,
      sponsors_count: effectiveSponsorsCount,
      allow_paid_registration: allowPaid,
      allow_free_registration: allowFree,
      show_pricing: showPricing,
      terms_id: terms_id || null,
    };
    invalidateFastCache("events_");
    invalidateFastCache("event_slug_");
    io.emit("event_created", newEvent);

    return res.status(201).json({ success: true, message: "Event created successfully!", data: newEvent });
  } catch (err: any) {
    console.error("Create Event DB Error:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to create event." });
  }
});

// 3. Update existing event
app.put("/api/admin/events/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  await processEventMediaFields(req.body);
  const {
    title,
    category,
    date,
    time,
    city,
    venue,
    locations,
    description,
    full_description,
    about_content,
    image,
    about_image,
    speakers,
    status,
    is_featured,
    speakers_list,
    zura_list,
    sponsors_list,
    gallery_list,
    agenda_list,
    map_url,
    venue_address,
    delegates_count,
    speakers_count,
    sponsors_count,
    allow_paid_registration,
    allow_free_registration,
    show_pricing,
    terms_id,
  } = req.body;

  const locationsStr = typeof locations === "string" ? locations : JSON.stringify(locations || []);
  const speakersListStr = typeof speakers_list === "string" ? speakers_list : JSON.stringify(speakers_list || []);
  const zuraListStr = typeof zura_list === "string" ? zura_list : JSON.stringify(zura_list || []);
  const sponsorsListStr = typeof sponsors_list === "string" ? sponsors_list : JSON.stringify(sponsors_list || []);
  const galleryListStr = typeof gallery_list === "string" ? gallery_list : JSON.stringify(gallery_list || []);
  const agendaListStr = typeof agenda_list === "string" ? agenda_list : JSON.stringify(agenda_list || []);

  const effectiveDelegatesCount = delegates_count || "500+";
  const effectiveSpeakersCount = speakers_count || `${speakers || 30}+`;
  const effectiveSponsorsCount = sponsors_count || "25+";
  const allowPaid = allow_paid_registration !== undefined ? (allow_paid_registration ? 1 : 0) : 1;
  const allowFree = allow_free_registration !== undefined ? (allow_free_registration ? 1 : 0) : 1;
  const showPricing = show_pricing !== undefined ? (show_pricing ? 1 : 0) : 1;

  try {
    if (pool) {
      await ensureEventsTable();
      await pool.query(
        `UPDATE events SET 
          title = ?, category = ?, date = ?, time = ?, city = ?, venue = ?, locations = ?, description = ?, full_description = ?, about_content = ?, image = ?, about_image = ?, speakers = ?, status = ?, is_featured = ?, speakers_list = ?, zura_list = ?, sponsors_list = ?, gallery_list = ?, agenda_list = ?, map_url = ?, venue_address = ?, delegates_count = ?, speakers_count = ?, sponsors_count = ?, allow_paid_registration = ?, allow_free_registration = ?, show_pricing = ?, terms_id = ?
         WHERE id = ?`,
        [
          title,
          category,
          date,
          time,
          city,
          venue,
          locationsStr,
          description,
          full_description || description,
          about_content || full_description || description,
          image,
          about_image || "",
          speakers,
          status,
          is_featured ? 1 : 0,
          speakersListStr,
          zuraListStr,
          sponsorsListStr,
          galleryListStr,
          agendaListStr,
          map_url || "",
          venue_address || `${venue}, ${city}`,
          effectiveDelegatesCount,
          effectiveSpeakersCount,
          effectiveSponsorsCount,
          allowPaid,
          allowFree,
          showPricing,
          terms_id || null,
          id,
        ]
      );
    }

    let finalEventData: any = null;
    if (pool) {
      const [rows]: any = await pool.query("SELECT * FROM events WHERE id = ? LIMIT 1", [id]);
      if (rows && rows.length > 0) {
        finalEventData = rows[0];
      }
    }

    if (!finalEventData) {
      finalEventData = {
        id,
        title,
        category,
        date,
        time,
        city,
        venue,
        locations: locationsStr,
        description,
        full_description,
        about_content: about_content || full_description || description,
        image,
        about_image: about_image || "",
        speakers,
        status,
        is_featured,
        speakers_list: speakersListStr,
        zura_list: zuraListStr,
        sponsors_list: sponsorsListStr,
        gallery_list: galleryListStr,
        agenda_list: agendaListStr,
        map_url,
        venue_address,
        delegates_count: effectiveDelegatesCount,
        speakers_count: effectiveSpeakersCount,
        sponsors_count: effectiveSponsorsCount,
        allow_paid_registration: allowPaid,
        allow_free_registration: allowFree,
        show_pricing: showPricing,
        terms_id: terms_id || null,
      };
    }

    invalidateFastCache("events_");
    invalidateFastCache("event_slug_");
    io.emit("event_updated", finalEventData);

    return res.json({ success: true, message: "Event updated successfully!", data: finalEventData });
  } catch (err: any) {
    console.error("Update Event DB Error:", err);
    return res.status(500).json({ success: false, message: "Failed to update event." });
  }
});

// ==========================================
// TERMS & CONDITIONS CMS ENDPOINTS
// ==========================================
// 1. Get all Terms & Conditions templates
app.get("/api/terms-conditions", async (req, res) => {
  try {
    if (pool) {
      await ensureTermsAndConditionsTable();
      const [rows]: any = await pool.query(
        "SELECT * FROM terms_and_conditions ORDER BY is_default DESC, created_at DESC"
      );
      const parsed = rows.map((r: any) => {
        let clauses = [];
        try {
          clauses = typeof r.clauses === "string" ? JSON.parse(r.clauses) : r.clauses;
        } catch (e) {
          clauses = DEFAULT_TERMS_CLAUSES;
        }
        return {
          ...r,
          clauses: Array.isArray(clauses) ? clauses : DEFAULT_TERMS_CLAUSES,
        };
      });
      return res.json({ success: true, data: parsed });
    }
    return res.json({
      success: true,
      data: [
        {
          id: "terms-default-10",
          title: "Standard Event Terms & Conditions (10 Key Clauses)",
          description: "Default standard 10-clause terms & conditions for executive conclaves and summits.",
          is_default: 1,
          clauses: DEFAULT_TERMS_CLAUSES,
        },
      ],
    });
  } catch (err: any) {
    console.error("[Terms] Error fetching terms list:", err);
    return res.status(500).json({ success: false, message: "Failed to fetch terms templates." });
  }
});

// 2. Get single Terms & Conditions by ID
app.get("/api/terms-conditions/:id", async (req, res) => {
  const { id } = req.params;
  try {
    const terms = await getEventTerms(id);
    return res.json({ success: true, data: terms });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: "Failed to fetch terms template." });
  }
});

// 3. Create new Terms & Conditions template (Admin)
app.post("/api/admin/terms-conditions", authenticateAdmin, async (req, res) => {
  const { title, description, clauses, is_default } = req.body;
  if (!title || !title.trim()) {
    return res.status(400).json({ success: false, message: "Template title is required." });
  }
  const id = `TERMS-${Date.now()}`;
  const clausesStr = typeof clauses === "string" ? clauses : JSON.stringify(clauses || DEFAULT_TERMS_CLAUSES);
  const isDef = is_default ? 1 : 0;

  try {
    if (pool) {
      await ensureTermsAndConditionsTable();
      if (isDef === 1) {
        await pool.query("UPDATE terms_and_conditions SET is_default = 0");
      }
      await pool.query(
        "INSERT INTO terms_and_conditions (id, title, description, clauses, is_default) VALUES (?, ?, ?, ?, ?)",
        [id, title.trim(), description || "", clausesStr, isDef]
      );
    }
    return res.status(201).json({
      success: true,
      message: "Terms & Conditions template created successfully!",
      data: {
        id,
        title: title.trim(),
        description: description || "",
        clauses: typeof clauses === "string" ? JSON.parse(clauses) : (clauses || DEFAULT_TERMS_CLAUSES),
        is_default: isDef,
      },
    });
  } catch (err: any) {
    console.error("[Terms] Create error:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to create terms template." });
  }
});

// 4. Update Terms & Conditions template (Admin)
app.put("/api/admin/terms-conditions/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  const { title, description, clauses, is_default } = req.body;
  if (!title || !title.trim()) {
    return res.status(400).json({ success: false, message: "Template title is required." });
  }
  const clausesStr = typeof clauses === "string" ? clauses : JSON.stringify(clauses || DEFAULT_TERMS_CLAUSES);
  const isDef = is_default ? 1 : 0;

  try {
    if (pool) {
      await ensureTermsAndConditionsTable();
      if (isDef === 1) {
        await pool.query("UPDATE terms_and_conditions SET is_default = 0 WHERE id != ?", [id]);
      }
      await pool.query(
        "UPDATE terms_and_conditions SET title = ?, description = ?, clauses = ?, is_default = ? WHERE id = ?",
        [title.trim(), description || "", clausesStr, isDef, id]
      );
    }
    return res.json({
      success: true,
      message: "Terms & Conditions template updated successfully!",
      data: {
        id,
        title: title.trim(),
        description: description || "",
        clauses: typeof clauses === "string" ? JSON.parse(clauses) : (clauses || DEFAULT_TERMS_CLAUSES),
        is_default: isDef,
      },
    });
  } catch (err: any) {
    console.error("[Terms] Update error:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to update terms template." });
  }
});

// 5. Delete Terms & Conditions template (Admin)
app.delete("/api/admin/terms-conditions/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    if (pool) {
      const [rows]: any = await pool.query("SELECT is_default FROM terms_and_conditions WHERE id = ?", [id]);
      if (rows && rows.length > 0 && rows[0].is_default === 1) {
        return res.status(400).json({ success: false, message: "Cannot delete the default template. Set another template as default first." });
      }
      await pool.query("DELETE FROM terms_and_conditions WHERE id = ?", [id]);
      await pool.query("UPDATE events SET terms_id = NULL WHERE terms_id = ?", [id]);
    }
    return res.json({ success: true, message: "Terms template deleted successfully." });
  } catch (err: any) {
    console.error("[Terms] Delete error:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to delete terms template." });
  }
});

// Quick toggle registration buttons visibility
app.patch("/api/admin/events/:id/registration-visibility", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  const { allow_paid_registration, allow_free_registration, show_pricing } = req.body;

  try {
    if (pool) {
      await ensureEventsTable();
      const updates: string[] = [];
      const values: any[] = [];
      if (allow_paid_registration !== undefined) {
        updates.push("allow_paid_registration = ?");
        values.push(allow_paid_registration ? 1 : 0);
      }
      if (allow_free_registration !== undefined) {
        updates.push("allow_free_registration = ?");
        values.push(allow_free_registration ? 1 : 0);
      }
      if (show_pricing !== undefined) {
        updates.push("show_pricing = ?");
        values.push(show_pricing ? 1 : 0);
      }
      if (updates.length > 0) {
        values.push(id);
        await pool.query(`UPDATE events SET ${updates.join(", ")} WHERE id = ?`, values);
      }
    }
    invalidateFastCache("events_");
    invalidateFastCache("event_slug_");
    io.emit("event_registration_visibility_changed", { id, allow_paid_registration, allow_free_registration, show_pricing });
    return res.json({ success: true, message: "Registration buttons visibility updated!" });
  } catch (err: any) {
    console.error("Visibility toggle error:", err);
    return res.status(500).json({ success: false, message: "Failed to update registration visibility." });
  }
});


// Certificate template management for event
app.get("/api/admin/events/:id/certificate", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    if (!pool) return res.json({ success: true, certificate_settings: null });
    await ensureEventsTable();
    const [rows]: any = await pool.query("SELECT id, title, date, venue, city, certificate_settings FROM events WHERE id = ? LIMIT 1", [id]);
    if (!rows || rows.length === 0) {
      return res.status(404).json({ success: false, message: "Event not found." });
    }
    const evt = rows[0];
    let certSettings: any = null;
    if (evt.certificate_settings) {
      try {
        certSettings = typeof evt.certificate_settings === "string" ? JSON.parse(evt.certificate_settings) : evt.certificate_settings;
      } catch (e) {}
    }
    return res.json({
      success: true,
      event: { id: evt.id, title: evt.title, date: evt.date, venue: evt.venue, city: evt.city },
      certificate_settings: certSettings,
    });
  } catch (err: any) {
    console.error("Get Event Certificate Error:", err);
    return res.status(500).json({ success: false, message: "Failed to load certificate settings." });
  }
});

app.put("/api/admin/events/:id/certificate", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  const { certificate_settings } = req.body;
  try {
    if (pool) {
      await ensureEventsTable();
      const certStr = typeof certificate_settings === "string" ? certificate_settings : JSON.stringify(certificate_settings || {});
      await pool.query("UPDATE events SET certificate_settings = ? WHERE id = ?", [certStr, id]);
    }
    invalidateFastCache("events_");
    invalidateFastCache("event_slug_");
    io.emit("event_certificate_updated", { id, certificate_settings });
    return res.json({ success: true, message: "Certificate template & design saved successfully!" });
  } catch (err: any) {
    console.error("Update Event Certificate Error:", err);
    return res.status(500).json({ success: false, message: "Failed to save certificate settings." });
  }
});

// 4. Delete event
app.delete("/api/admin/events/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;

  try {
    if (pool) {
      await pool.query("DELETE FROM events WHERE id = ?", [id]);
    }
    invalidateFastCache("events_");
    invalidateFastCache("event_slug_");
    io.emit("event_deleted", { id });
    return res.json({ success: true, message: "Event deleted successfully!" });
  } catch (err) {
    console.error("Delete Event DB Error:", err);
    return res.status(500).json({ success: false, message: "Failed to delete event." });
  }
});

// 5. Toggle Publish / Draft status
app.patch("/api/admin/events/:id/status", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  const { status } = req.body;

  try {
    if (pool) {
      await pool.query("UPDATE events SET status = ? WHERE id = ?", [status, id]);
    }
    invalidateFastCache("events_");
    invalidateFastCache("event_slug_");
    invalidateFastCache("popup_active");
    io.emit("event_status_changed", { id, status });
    return res.json({ success: true, message: `Event status changed to ${status}!` });
  } catch (err) {
    console.error("Status Toggle Error:", err);
    return res.status(500).json({ success: false, message: "Failed to change status." });
  }
});

// 6. Toggle Featured state
app.patch("/api/admin/events/:id/featured", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  const { is_featured } = req.body;

  try {
    if (pool) {
      await pool.query("UPDATE events SET is_featured = ? WHERE id = ?", [is_featured ? 1 : 0, id]);
    }
    invalidateFastCache("events_");
    invalidateFastCache("event_slug_");
    io.emit("event_featured_changed", { id, is_featured });
    return res.json({ success: true, message: `Event featured state updated!` });
  } catch (err) {
    console.error("Featured Toggle Error:", err);
    return res.status(500).json({ success: false, message: "Failed to update featured state." });
  }
});

// ==========================================
// PARTNERS & COLLABORATORS API ENDPOINTS
// ==========================================

// Get all partners (Public for carousel with no-cache option)
app.get("/api/partners", async (req, res) => {
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  const cacheKey = "partners_list";
  const cached = getFastCache(cacheKey);
  if (cached && Array.isArray((cached as any).partners)) {
    return res.json(cached);
  }

  try {
    if (pool) {
      const [rows]: any = await pool.query("SELECT * FROM partners ORDER BY priority ASC, created_at DESC");
      const resp = { success: true, partners: rows, data: rows };
      setFastCache(cacheKey, resp, 10);
      return res.json(resp);
    }
    return res.json({ success: true, partners: [], data: [] });
  } catch (err: any) {
    console.error("Fetch Partners Error:", err);
    return res.status(500).json({ success: false, message: "Failed to fetch partners", partners: [] });
  }
});

// Admin create partner
app.post("/api/admin/partners", authenticateAdmin, async (req, res) => {
  let { brand_name, logo, website, category, priority, status } = req.body;
  if (!brand_name || !brand_name.trim() || !logo || !logo.trim()) {
    return res.status(400).json({ success: false, message: "Brand name and logo are required" });
  }

  const processedLogo = saveBase64Image(logo.trim());
  const id = `PTR-${Date.now().toString().slice(-6)}-${Math.floor(1000 + Math.random() * 9000)}`;
  const prioVal = Number(priority) || 0;
  const statusVal = status === "Inactive" ? "Inactive" : "Active";
  const cleanBrandName = brand_name.trim();
  const cleanWebsite = (website || "").trim();
  const cleanCategory = category || "Strategic Partner";

  try {
    if (pool) {
      await pool.query(
        `INSERT INTO partners (id, brand_name, logo, website, category, priority, status, created_at) 
         VALUES (?, ?, ?, ?, ?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE
          brand_name = VALUES(brand_name),
          logo = VALUES(logo),
          website = VALUES(website),
          category = VALUES(category),
          priority = VALUES(priority),
          status = VALUES(status);`,
        [id, cleanBrandName, processedLogo, cleanWebsite, cleanCategory, prioVal, statusVal]
      );
    }
    invalidateFastCache("partners_list");
    invalidateFastCache("partners");
    const newPartner = {
      id,
      brand_name: cleanBrandName,
      logo: processedLogo,
      website: cleanWebsite,
      category: cleanCategory,
      priority: prioVal,
      status: statusVal,
      created_at: new Date().toISOString(),
    };
    io.emit("partner_updated", { type: "add", partner: newPartner });
    return res.json({ success: true, partner: newPartner, message: "Partner collaborator added successfully!" });
  } catch (err: any) {
    console.error("Create Partner Error:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to create partner" });
  }
});

// Admin edit/update partner
app.put("/api/admin/partners/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  let { brand_name, logo, website, category, priority, status } = req.body;
  if (!brand_name || !brand_name.trim()) {
    return res.status(400).json({ success: false, message: "Brand name is required." });
  }

  const processedLogo = logo ? saveBase64Image(logo.trim()) : "";
  const prioVal = Number(priority) || 0;
  const statusVal = status === "Inactive" ? "Inactive" : "Active";
  const cleanBrandName = brand_name.trim();
  const cleanWebsite = (website || "").trim();
  const cleanCategory = category || "Strategic Partner";

  try {
    if (pool) {
      const [existing]: any = await pool.query("SELECT id FROM partners WHERE id = ? LIMIT 1", [id]);
      if (existing && existing.length > 0) {
        if (processedLogo) {
          await pool.query(
            "UPDATE partners SET brand_name = ?, logo = ?, website = ?, category = ?, priority = ?, status = ? WHERE id = ?",
            [cleanBrandName, processedLogo, cleanWebsite, cleanCategory, prioVal, statusVal, id]
          );
        } else {
          await pool.query(
            "UPDATE partners SET brand_name = ?, website = ?, category = ?, priority = ?, status = ? WHERE id = ?",
            [cleanBrandName, cleanWebsite, cleanCategory, prioVal, statusVal, id]
          );
        }
      } else {
        // Fallback: If editing an item not yet in MySQL (e.g. from initial hardcoded fallback), insert it
        await pool.query(
          "INSERT INTO partners (id, brand_name, logo, website, category, priority, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())",
          [id, cleanBrandName, processedLogo || "/assets/UPDATED LOGO-BbVqtYqk.jpeg", cleanWebsite, cleanCategory, prioVal, statusVal]
        );
      }
    }
    invalidateFastCache("partners_list");
    invalidateFastCache("partners");
    io.emit("partner_updated", { type: "update", id });
    return res.json({ success: true, message: "Partner collaborator updated successfully!" });
  } catch (err: any) {
    console.error("Update Partner Error:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to update partner" });
  }
});

// Admin delete partner
app.delete("/api/admin/partners/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    if (pool) {
      await pool.query("DELETE FROM partners WHERE id = ?", [id]);
    }
    invalidateFastCache("partners_list");
    invalidateFastCache("partners");
    io.emit("partner_updated", { type: "delete", id });
    return res.json({ success: true, message: "Partner deleted successfully" });
  } catch (err: any) {
    console.error("Delete Partner Error:", err);
    return res.status(500).json({ success: false, message: "Failed to delete partner" });
  }
});

// Draft / Step-by-Step Partner Lead Capture
app.post("/api/partners/draft", async (req, res) => {
  try {
    const {
      submissionId,
      step = 1,
      company_name = "",
      website = "",
      industry = "",
      location = "",
      contact_person = "",
      designation = "",
      email = "",
      phone = "",
      partnership_type = "Strategic Partner",
      message = "",
    } = req.body;

    const id = submissionId || `PRT-SUB-${Date.now().toString().slice(-6)}`;
    const dropStatus = step === 1 ? "Dropped (Partner Step 1)" : "Dropped (Partner Step 2)";

    if (pool) {
      const [existing]: any = await pool.query("SELECT id FROM partner_submissions WHERE id = ? LIMIT 1", [id]);
      if (existing && existing.length > 0) {
        await pool.query(
          `UPDATE partner_submissions SET
            company_name = COALESCE(NULLIF(?, ''), company_name),
            website = COALESCE(NULLIF(?, ''), website),
            industry = COALESCE(NULLIF(?, ''), industry),
            location = COALESCE(NULLIF(?, ''), location),
            contact_person = COALESCE(NULLIF(?, ''), contact_person),
            designation = COALESCE(NULLIF(?, ''), designation),
            email = COALESCE(NULLIF(?, ''), email),
            phone = COALESCE(NULLIF(?, ''), phone),
            partnership_type = COALESCE(NULLIF(?, ''), partnership_type),
            message = COALESCE(NULLIF(?, ''), message),
            status = CASE WHEN status = 'Pending' OR status = 'Replied' THEN status ELSE ? END
          WHERE id = ?`,
          [
            company_name, website, industry, location, contact_person, designation, email, phone, partnership_type, message, dropStatus, id
          ]
        );
      } else {
        await pool.query(
          `INSERT INTO partner_submissions (id, company_name, website, industry, location, contact_person, designation, email, phone, partnership_type, message, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id, company_name || "Draft Company", website || "", industry || "General", location || "N/A",
            contact_person || "Partner Representative", designation || "Executive", email || "draft@etmedia.in", phone || "N/A",
            partnership_type || "Strategic Partner", message || "Draft Partner Inquiry", dropStatus
          ]
        );
      }
    }

    return res.json({ success: true, submissionId: id });
  } catch (err: any) {
    console.error("Partner Draft Error:", err);
    return res.json({ success: true, submissionId: req.body.submissionId || `PRT-SUB-${Date.now()}` });
  }
});

// Submit Partner Form (Public)
app.post("/api/partners/submit", async (req, res) => {
  const {
    submissionId,
    company_name,
    website,
    industry,
    location,
    contact_person,
    designation,
    email,
    phone,
    partnership_type,
    message,
  } = req.body;

  if (!company_name || !industry || !location || !contact_person || !designation || !email || !phone || !partnership_type) {
    return res.status(400).json({ success: false, message: "Please fill in all required fields marked with *" });
  }

  if (!isValidCompanyName(company_name)) {
    return res.status(400).json({ success: false, message: "Please enter a valid company or organization name." });
  }

  if (!isValidLocation(location)) {
    return res.status(400).json({ success: false, message: "Please enter a valid city or headquarters location." });
  }

  if (!isValidName(contact_person)) {
    return res.status(400).json({ success: false, message: "Please enter a valid primary contact person name." });
  }

  if (!isValidDesignation(designation)) {
    return res.status(400).json({ success: false, message: "Please enter a valid professional designation (e.g. Vice President, Director)." });
  }

  if (!isValidEmail(email)) {
    return res.status(400).json({ success: false, message: "Please provide a valid official corporate email address." });
  }

  if (!isValidPhone(phone)) {
    return res.status(400).json({ success: false, message: "Please provide a valid 10-digit contact mobile number." });
  }

  const id = submissionId || `PRT-SUB-${Date.now().toString().slice(-6)}`;
  const submissionData = {
    id,
    company_name,
    website: website || "",
    industry,
    location,
    contact_person,
    designation,
    email,
    phone,
    partnership_type,
    message: message || "",
    status: "Pending",
    created_at: new Date().toISOString(),
  };

  try {
    if (pool) {
      const [existing]: any = await pool.query("SELECT id FROM partner_submissions WHERE id = ? LIMIT 1", [id]);
      if (existing && existing.length > 0) {
        await pool.query(
          `UPDATE partner_submissions SET 
            company_name = ?, website = ?, industry = ?, location = ?, 
            contact_person = ?, designation = ?, email = ?, phone = ?, 
            partnership_type = ?, message = ?, status = 'Pending' 
          WHERE id = ?`,
          [company_name, website || "", industry, location, contact_person, designation, email, phone, partnership_type, message || "", id]
        );
      } else {
        await pool.query(
          `INSERT INTO partner_submissions (id, company_name, website, industry, location, contact_person, designation, email, phone, partnership_type, message, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending')`,
          [id, company_name, website || "", industry, location, contact_person, designation, email, phone, partnership_type, message || ""]
        );
      }
    }

    io.to(ADMIN_ROOM).emit("new_partner_submission", submissionData);

    // Send auto confirmation email to user & notification to admin email registration@etmedia.in
    sendPartnerAdminNotificationEmail(submissionData).catch(err => console.error("Partner admin notification error:", err));
    sendPartnerConfirmationEmail({
      contactPerson: contact_person,
      email,
      companyName: company_name,
    }).catch(err => console.error("Partner email sending error:", err));

    return res.json({
      success: true,
      message: "Partner application submitted successfully!",
      submission: submissionData,
    });
  } catch (err: any) {
    console.error("Partner Submission Error:", err);
    return res.status(500).json({ success: false, message: "Failed to submit partner application." });
  }
});

// Admin fetch partner submissions
app.get("/api/admin/partner-submissions", authenticateAdmin, async (req, res) => {
  try {
    if (pool) {
      const [rows]: any = await pool.query("SELECT * FROM partner_submissions ORDER BY created_at DESC");
      return res.json({ success: true, submissions: rows });
    }
    return res.json({ success: true, submissions: [] });
  } catch (err: any) {
    console.error("Fetch Partner Submissions Error:", err);
    return res.status(500).json({ success: false, message: "Failed to fetch partner submissions" });
  }
});

// Admin delete partner submission
app.delete("/api/admin/partner-submissions/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    if (pool) {
      await pool.query("DELETE FROM partner_submissions WHERE id = ?", [id]);
    }
    return res.json({ success: true, message: "Partner inquiry deleted" });
  } catch (err: any) {
    console.error("Delete Partner Submission Error:", err);
    return res.status(500).json({ success: false, message: "Failed to delete submission" });
  }
});

// Admin reply to partner form submission
app.post("/api/admin/partner-submissions/:id/reply", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  const { reply_message, recipient_email, contact_person } = req.body;

  if (!reply_message || !recipient_email) {
    return res.status(400).json({ success: false, message: "Reply message and recipient email are required." });
  }

  try {
    if (pool) {
      await pool.query("UPDATE partner_submissions SET status = 'Replied' WHERE id = ?", [id]);
    }

    // Send email response
    await mailTransporter.sendMail({
      from: `"Executive Talks Media Business Intelligence" <${smtpUser.trim()}>`,
      to: recipient_email,
      subject: `Response to your Partnership Inquiry — Executive Talks Media Business Intelligence`,
      text: reply_message,
      html: `
        <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 25px; border: 1px solid #e2e8f0; border-radius: 12px; background-color: #ffffff;">
          <h3 style="color: #00AEEF; margin-top: 0;">Executive Talks Media Strategic Partnerships</h3>
          <p>Dear <strong>${contact_person || "Partner"}</strong>,</p>
          <div style="background-color: #f8fafc; border-left: 4px solid #00AEEF; padding: 15px; border-radius: 6px; font-size: 14px; line-height: 1.6; color: #1e293b;">
            ${reply_message.replace(/\n/g, "<br/>")}
          </div>
          <p style="color: #64748b; font-size: 13px; margin-top: 20px;">
            Best regards,<br/>
            <strong>Executive Talks Media Strategic Partnerships Team</strong><br/>
            <a href="mailto:${supportEmail}" style="color: #00AEEF; text-decoration: none;">${supportEmail}</a>
          </p>
        </div>
      `,
    });

    return res.json({ success: true, message: `Reply sent successfully to ${recipient_email}!` });
  } catch (err: any) {
    console.error("Partner Reply Error:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to send partner reply." });
  }
});


// ==========================================
// EXECUTIVE TALKS MAGAZINE API ENDPOINTS
// ==========================================

// Get all magazines (Public)
app.get("/api/magazines", async (req, res) => {
  try {
    if (pool) {
      const [rows]: any = await pool.query("SELECT * FROM magazines ORDER BY is_featured DESC, created_at DESC");
      return res.json({ success: true, magazines: rows });
    }
    return res.json({ success: true, magazines: [] });
  } catch (err: any) {
    console.error("Fetch Magazines Error:", err);
    return res.status(500).json({ success: false, message: "Failed to fetch magazines" });
  }
});

// Admin create magazine issue
app.post("/api/admin/magazines", authenticateAdmin, async (req, res) => {
  let { issue, title, date, month, cover, pdf_url, pages_list, category, description, is_featured } = req.body;
  if (!title || !cover) {
    return res.status(400).json({ success: false, message: "Title and Cover image are required" });
  }

  cover = saveBase64Image(cover);

  const id = `MAG-${Date.now().toString().slice(-6)}`;
  const pagesJson = typeof pages_list === "string" ? pages_list : JSON.stringify(pages_list || [cover]);

  try {
    if (pool) {
      await pool.query(
        "INSERT INTO magazines (id, issue, title, date, month, cover, pdf_url, pages_list, category, description, is_featured) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
          id,
          issue || "Special Issue",
          title,
          date || "2026",
          month || date || "2026",
          cover,
          pdf_url || "",
          pagesJson,
          category || "Leadership",
          description || "",
          is_featured ? 1 : 0,
        ]
      );
    }
    const newMag = {
      id,
      issue: issue || "Special Issue",
      title,
      date: date || "2026",
      month: month || date || "2026",
      cover,
      pdf_url: pdf_url || "",
      pages_list: pagesJson,
      category: category || "Leadership",
      description: description || "",
      is_featured: is_featured ? 1 : 0,
      created_at: new Date(),
    };
    io.emit("magazine_updated", { type: "add", magazine: newMag });
    return res.json({ success: true, magazine: newMag, message: "Magazine issue published successfully!" });
  } catch (err: any) {
    console.error("Create Magazine Error:", err);
    return res.status(500).json({ success: false, message: "Failed to create magazine" });
  }
});

// Admin update magazine issue
app.put("/api/admin/magazines/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  let { issue, title, date, month, cover, pdf_url, pages_list, category, description, is_featured } = req.body;

  if (cover) {
    cover = saveBase64Image(cover);
  }

  const pagesJson = typeof pages_list === "string" ? pages_list : JSON.stringify(pages_list || [cover]);

  try {
    if (pool) {
      await pool.query(
        "UPDATE magazines SET issue = ?, title = ?, date = ?, month = ?, cover = ?, pdf_url = ?, pages_list = ?, category = ?, description = ?, is_featured = ? WHERE id = ?",
        [
          issue,
          title,
          date,
          month || date,
          cover,
          pdf_url || "",
          pagesJson,
          category || "Leadership",
          description || "",
          is_featured ? 1 : 0,
          id,
        ]
      );
    }
    io.emit("magazine_updated", { type: "update", id });
    return res.json({ success: true, message: "Magazine issue updated successfully!" });
  } catch (err: any) {
    console.error("Update Magazine Error:", err);
    return res.status(500).json({ success: false, message: "Failed to update magazine" });
  }
});

// Admin delete magazine issue
app.delete("/api/admin/magazines/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    if (pool) {
      await pool.query("DELETE FROM magazines WHERE id = ?", [id]);
    }
    io.emit("magazine_updated", { type: "delete", id });
    return res.json({ success: true, message: "Magazine issue deleted" });
  } catch (err: any) {
    console.error("Delete Magazine Error:", err);
    return res.status(500).json({ success: false, message: "Failed to delete magazine" });
  }
});

// Admin toggle featured state
app.patch("/api/admin/magazines/:id/featured", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  const { is_featured } = req.body;
  try {
    if (pool) {
      await pool.query("UPDATE magazines SET is_featured = ? WHERE id = ?", [is_featured ? 1 : 0, id]);
    }
    io.emit("magazine_updated", { type: "featured", id, is_featured });
    return res.json({ success: true, message: "Featured state updated" });
  } catch (err: any) {
    console.error("Toggle Magazine Featured Error:", err);
    return res.status(500).json({ success: false, message: "Failed to toggle featured state" });
  }
});

// ==========================================
// EXECUTIVE TALKS NEWS & MEDIA API ENDPOINTS
// ==========================================

// 1. Get all published news items (Public)
app.get("/api/news", async (req, res) => {
  try {
    const { category, type, search, limit } = req.query;
    if (pool) {
      let query = "SELECT * FROM news WHERE status = 'published'";
      const params: any[] = [];

      if (category && category !== "all") {
        query += " AND category = ?";
        params.push(category);
      }
      if (type && type !== "all") {
        query += " AND type = ?";
        params.push(type);
      }
      if (search) {
        query += " AND (title LIKE ? OR summary LIKE ? OR source_name LIKE ?)";
        const term = `%${search}%`;
        params.push(term, term, term);
      }

      query += " ORDER BY is_featured DESC, published_date DESC, created_at DESC";

      if (limit) {
        const lim = parseInt(String(limit), 10) || 50;
        query += ` LIMIT ${lim}`;
      }

      const [rows]: any = await pool.query(query, params);
      return res.json({ success: true, news: rows });
    }
    return res.json({ success: true, news: [] });
  } catch (err: any) {
    console.error("Fetch News Error:", err);
    return res.status(500).json({ success: false, message: "Failed to fetch news" });
  }
});

// 2. Get single news item & track view count
app.get("/api/news/:id", async (req, res) => {
  try {
    const { id } = req.params;
    if (pool) {
      const [rows]: any = await pool.query("SELECT * FROM news WHERE id = ?", [id]);
      if (rows.length === 0) {
        return res.status(404).json({ success: false, message: "News item not found" });
      }
      pool.query("UPDATE news SET views_count = views_count + 1 WHERE id = ?", [id]).catch(() => {});
      return res.json({ success: true, news: rows[0] });
    }
    return res.status(404).json({ success: false, message: "News item not found" });
  } catch (err: any) {
    console.error("Fetch Single News Error:", err);
    return res.status(500).json({ success: false, message: "Failed to fetch news item" });
  }
});

// 3. Admin: Get all news (including drafts)
app.get("/api/admin/news", authenticateAdmin, async (_req, res) => {
  try {
    if (pool) {
      const [rows]: any = await pool.query("SELECT * FROM news ORDER BY is_featured DESC, published_date DESC, created_at DESC");
      return res.json({ success: true, news: rows });
    }
    return res.json({ success: true, news: [] });
  } catch (err: any) {
    console.error("Admin Fetch News Error:", err);
    return res.status(500).json({ success: false, message: "Failed to fetch news for admin" });
  }
});

// 4. Admin create news item
app.post("/api/admin/news", authenticateAdmin, async (req, res) => {
  let { title, type, url, source_name, summary, content, thumbnail_url, video_url, published_date, category, status, is_featured } = req.body;
  if (!title || !url) {
    return res.status(400).json({ success: false, message: "Title and Target URL are required" });
  }

  if (thumbnail_url && thumbnail_url.startsWith("data:image")) {
    thumbnail_url = saveBase64Image(thumbnail_url);
  }

  const effectiveType = type || "article";
  const effectiveSource = source_name || "Executive Talks Media";
  const effectiveCategory = category || "Business";
  const effectiveStatus = status || "published";
  const effectiveFeatured = is_featured ? 1 : 0;
  const effectivePublishedDate = published_date ? new Date(published_date) : new Date();

  try {
    if (pool) {
      const [result]: any = await pool.query(
        `INSERT INTO news (title, type, url, source_name, summary, content, thumbnail_url, video_url, published_date, category, status, is_featured)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          title,
          effectiveType,
          url,
          effectiveSource,
          summary || "",
          content || "",
          thumbnail_url || "",
          video_url || "",
          effectivePublishedDate,
          effectiveCategory,
          effectiveStatus,
          effectiveFeatured,
        ]
      );
      const insertedId = result.insertId;
      const [rows]: any = await pool.query("SELECT * FROM news WHERE id = ?", [insertedId]);
      const newNews = rows[0] || { id: insertedId, title, url, type: effectiveType };

      io.emit("news_updated", { type: "add", news: newNews });
      return res.json({ success: true, news: newNews, message: "News article added and published in real-time!" });
    }
    return res.status(500).json({ success: false, message: "Database not connected" });
  } catch (err: any) {
    console.error("Create News Error:", err);
    return res.status(500).json({ success: false, message: "Failed to create news" });
  }
});

// 5. Admin update news item
app.put("/api/admin/news/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  let { title, type, url, source_name, summary, content, thumbnail_url, video_url, published_date, category, status, is_featured } = req.body;

  if (thumbnail_url && thumbnail_url.startsWith("data:image")) {
    thumbnail_url = saveBase64Image(thumbnail_url);
  }

  try {
    if (pool) {
      await pool.query(
        `UPDATE news SET 
          title = COALESCE(?, title),
          type = COALESCE(?, type),
          url = COALESCE(?, url),
          source_name = COALESCE(?, source_name),
          summary = COALESCE(?, summary),
          content = COALESCE(?, content),
          thumbnail_url = COALESCE(?, thumbnail_url),
          video_url = COALESCE(?, video_url),
          published_date = COALESCE(?, published_date),
          category = COALESCE(?, category),
          status = COALESCE(?, status),
          is_featured = COALESCE(?, is_featured)
        WHERE id = ?`,
        [
          title,
          type,
          url,
          source_name,
          summary,
          content,
          thumbnail_url,
          video_url,
          published_date ? new Date(published_date) : undefined,
          category,
          status,
          is_featured !== undefined ? (is_featured ? 1 : 0) : undefined,
          id,
        ]
      );
      const [rows]: any = await pool.query("SELECT * FROM news WHERE id = ?", [id]);
      const updatedNews = rows[0];
      io.emit("news_updated", { type: "update", id, news: updatedNews });
      return res.json({ success: true, news: updatedNews, message: "News article updated successfully!" });
    }
    return res.status(500).json({ success: false, message: "Database not connected" });
  } catch (err: any) {
    console.error("Update News Error:", err);
    return res.status(500).json({ success: false, message: "Failed to update news" });
  }
});

// 6. Admin delete news item
app.delete("/api/admin/news/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    if (pool) {
      await pool.query("DELETE FROM news WHERE id = ?", [id]);
    }
    io.emit("news_updated", { type: "delete", id });
    return res.json({ success: true, message: "News article deleted successfully" });
  } catch (err: any) {
    console.error("Delete News Error:", err);
    return res.status(500).json({ success: false, message: "Failed to delete news" });
  }
});

// 7. Admin toggle featured status
app.patch("/api/admin/news/:id/featured", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  const { is_featured } = req.body;
  try {
    if (pool) {
      await pool.query("UPDATE news SET is_featured = ? WHERE id = ?", [is_featured ? 1 : 0, id]);
    }
    io.emit("news_updated", { type: "featured", id, is_featured });
    return res.json({ success: true, message: "News featured state updated" });
  } catch (err: any) {
    console.error("Toggle News Featured Error:", err);
    return res.status(500).json({ success: false, message: "Failed to toggle featured status" });
  }
});

// ==========================================
// EMAIL SUBJECT CONFIGURATION API ENDPOINTS
// ==========================================

// 1. Get all configured email subject templates
app.get("/api/admin/email-subjects", authenticateAdmin, async (_req, res) => {
  try {
    let rows: any[] = [];
    if (pool) {
      const [dbRows]: any = await pool.query("SELECT * FROM email_subject_configs ORDER BY category ASC, id ASC");
      rows = dbRows;
    }
    if (!rows || rows.length === 0) {
      rows = DEFAULT_EMAIL_SUBJECT_CONFIGS as any[];
    } else {
      rows = rows.map((r) => ({
        ...r,
        available_variables: typeof r.available_variables === "string" ? JSON.parse(r.available_variables || "[]") : (r.available_variables || []),
      }));
    }
    return res.json({ success: true, configs: rows });
  } catch (err: any) {
    console.error("[API] Error fetching email subject configs:", err);
    return res.status(500).json({ success: false, message: err.message, configs: DEFAULT_EMAIL_SUBJECT_CONFIGS });
  }
});

// 2. Update an email subject & body template
app.put("/api/admin/email-subjects/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  const { prefix, suffix, subject_template, body_intro, body_template, body_notes, is_active } = req.body;

  try {
    if (!pool) {
      return res.status(503).json({ success: false, message: "Database not connected." });
    }

    const cleanPrefix = prefix !== undefined ? String(prefix) : "";
    const cleanSuffix = suffix !== undefined ? String(suffix) : "";
    let cleanTemplate = subject_template !== undefined ? String(subject_template).trim() : "";
    const cleanIntro = body_intro !== undefined ? String(body_intro) : "";
    const cleanBody = body_template !== undefined ? String(body_template) : "";
    const cleanNotes = body_notes !== undefined ? String(body_notes) : "";

    // If template was left blank, synthesize from prefix + {event_name} + suffix
    if (!cleanTemplate) {
      cleanTemplate = `${cleanPrefix}{event_name}${cleanSuffix}`.trim();
    }

    const activeVal = is_active === false || is_active === 0 ? 0 : 1;

    await pool.query(
      `UPDATE email_subject_configs 
       SET prefix = ?, suffix = ?, subject_template = ?, body_intro = ?, body_template = ?, body_notes = ?, is_active = ?, updated_at = NOW() 
       WHERE id = ?`,
      [cleanPrefix, cleanSuffix, cleanTemplate, cleanIntro, cleanBody, cleanNotes, activeVal, id]
    );

    if (io) {
      io.emit("email_subjects_updated", { id, updated_at: new Date().toISOString() });
    }

    return res.json({
      success: true,
      message: `✅ Email template configuration updated successfully!`,
      config: {
        id,
        prefix: cleanPrefix,
        suffix: cleanSuffix,
        subject_template: cleanTemplate,
        body_intro: cleanIntro,
        body_template: cleanBody,
        body_notes: cleanNotes,
        is_active: activeVal,
      },
    });
  } catch (err: any) {
    console.error(`[API] Error updating email subject config ${id}:`, err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// 3. Reset an email subject template to default
app.post("/api/admin/email-subjects/reset/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  const defaultItem = DEFAULT_EMAIL_SUBJECT_CONFIGS.find((c) => c.id === id);
  if (!defaultItem) {
    return res.status(404).json({ success: false, message: "Default configuration not found." });
  }

  try {
    if (pool) {
      await pool.query(
        `UPDATE email_subject_configs 
         SET prefix = ?, suffix = ?, subject_template = ?, body_intro = ?, body_template = ?, body_notes = ?, is_active = 1, updated_at = NOW() 
         WHERE id = ?`,
        [
          defaultItem.prefix,
          defaultItem.suffix,
          defaultItem.subject_template,
          defaultItem.body_intro || "",
          defaultItem.body_template || "",
          defaultItem.body_notes || "",
          id,
        ]
      );
    }

    if (io) {
      io.emit("email_subjects_updated", { id, reset: true });
    }

    return res.json({
      success: true,
      message: `✅ Reset '${defaultItem.name}' to default email template!`,
      config: defaultItem,
    });
  } catch (err: any) {
    console.error(`[API] Error resetting email subject ${id}:`, err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// 4. Test render email subject preview
app.post("/api/admin/email-subjects/preview", authenticateAdmin, async (req, res) => {
  const { template, prefix, suffix, body_intro, body_template, body_notes, sampleData } = req.body;
  try {
    let tpl = (template || "").trim();
    if (!tpl) {
      tpl = `${prefix || ""}{event_name}${suffix || ""}`.trim();
    }
    const sample = sampleData || {
      event_name: "HR RECALL 2K26",
      delegate_name: "Ascend Labs",
      pass_id: "ETM-REG-697665-3996",
      company: "Ascend Labs Pvt Ltd",
      category: "Executive Delegate",
      city: "Hyderabad",
    };

    const replaceTokens = (text: string) => {
      if (!text) return "";
      return text
        .replace(/{event_name}/gi, sample.event_name || "HR RECALL 2K26")
        .replace(/{delegate_name}/gi, sample.delegate_name || "Ascend Labs")
        .replace(/{pass_id}/gi, sample.pass_id || "ETM-REG-697665-3996")
        .replace(/{company}/gi, sample.company || "Ascend Labs")
        .replace(/{category}/gi, sample.category || "Executive Delegate")
        .replace(/{city}/gi, sample.city || "Hyderabad");
    };

    let result = replaceTokens(tpl);
    if (prefix && !tpl.includes(prefix)) result = `${prefix}${result}`;
    if (suffix && !tpl.includes(suffix)) result = `${result}${suffix}`;

    result = result.replace(/\(\s*\)/g, "").replace(/\s+—\s*$/g, "").replace(/\s+-\s*$/g, "").replace(/\s{2,}/g, " ").trim();

    const renderedIntro = replaceTokens(body_intro || `Dear ${sample.delegate_name},`);
    const renderedBody = replaceTokens(body_template || "");
    const renderedNotes = replaceTokens(body_notes || "");

    return res.json({
      success: true,
      preview: result,
      renderedIntro,
      renderedBody,
      renderedNotes,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ==========================================
// CAREERS & JOBS API ENDPOINTS
// ==========================================

// Public PDF Resume Upload Handler (stores base64 data URI directly to MySQL column)
const MAX_RESUME_BYTES = 10 * 1024 * 1024; // 10 MB
app.post("/api/upload-resume", async (req, res) => {
  try {
    const declared = Number(req.headers["content-length"] || 0);
    if (declared > MAX_RESUME_BYTES) {
      return res.status(413).json({ success: false, message: "Resume file is too large (max 10 MB)." });
    }
    const chunks: Buffer[] = [];
    let received = 0;
    let aborted = false;
    req.on("data", (chunk: Buffer) => {
      if (aborted) return;
      received += chunk.length;
      if (received > MAX_RESUME_BYTES) {
        aborted = true;
        chunks.length = 0;
        res.status(413).json({ success: false, message: "Resume file is too large (max 10 MB)." });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (aborted) return;
      const buffer = Buffer.concat(chunks);
      const base64Str = buffer.toString("base64");
      const pdfDataUrl = `data:application/pdf;base64,${base64Str}`;
      return res.json({ success: true, url: pdfDataUrl, message: "Resume data stored directly in database!" });
    });
  } catch (err: any) {
    console.error("Resume Upload Error:", err);
    return res.status(500).json({ success: false, message: "Failed to upload resume file." });
  }
});

// Get all jobs (Public)
app.get("/api/jobs", async (req, res) => {
  try {
    if (pool) {
      const [rows]: any = await pool.query("SELECT * FROM jobs ORDER BY created_at DESC");
      return res.json({ success: true, jobs: rows });
    }
    return res.json({ success: true, jobs: [] });
  } catch (err: any) {
    console.error("Fetch Jobs Error:", err);
    return res.status(500).json({ success: false, message: "Failed to fetch job openings" });
  }
});

// Get single job details (Public)
app.get("/api/jobs/:id", async (req, res) => {
  const { id } = req.params;
  try {
    if (pool) {
      const [rows]: any = await pool.query("SELECT * FROM jobs WHERE id = ?", [id]);
      if (rows.length > 0) {
        return res.json({ success: true, job: rows[0] });
      }
    }
    return res.status(404).json({ success: false, message: "Job opening not found" });
  } catch (err: any) {
    console.error("Fetch Job Error:", err);
    return res.status(500).json({ success: false, message: "Failed to fetch job" });
  }
});

// Admin create job opening
app.post("/api/admin/jobs", authenticateAdmin, async (req, res) => {
  const { title, department, location, experience, description, responsibilities, qualifications, benefits, status } = req.body;
  if (!title || !department || !location || !experience || !description) {
    return res.status(400).json({ success: false, message: "Please complete all required job fields" });
  }

  const id = `JOB-${Date.now().toString().slice(-6)}`;
  const respJson = typeof responsibilities === "string" ? responsibilities : JSON.stringify(responsibilities || []);
  const qualJson = typeof qualifications === "string" ? qualifications : JSON.stringify(qualifications || []);
  const benJson = typeof benefits === "string" ? benefits : JSON.stringify(benefits || []);

  try {
    if (pool) {
      await pool.query(
        "INSERT INTO jobs (id, title, department, location, experience, description, responsibilities, qualifications, benefits, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [id, title, department, location, experience, description, respJson, qualJson, benJson, status || "Open"]
      );
    }
    const newJob = {
      id,
      title,
      department,
      location,
      experience,
      description,
      responsibilities: respJson,
      qualifications: qualJson,
      benefits: benJson,
      status: status || "Open",
      created_at: new Date(),
    };
    io.emit("job_updated", { type: "add", job: newJob });
    return res.json({ success: true, job: newJob, message: "Job opening published successfully!" });
  } catch (err: any) {
    console.error("Create Job Error:", err);
    return res.status(500).json({ success: false, message: "Failed to create job" });
  }
});

// Admin update job opening
app.put("/api/admin/jobs/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  const { title, department, location, experience, description, responsibilities, qualifications, benefits, status } = req.body;

  const respJson = typeof responsibilities === "string" ? responsibilities : JSON.stringify(responsibilities || []);
  const qualJson = typeof qualifications === "string" ? qualifications : JSON.stringify(qualifications || []);
  const benJson = typeof benefits === "string" ? benefits : JSON.stringify(benefits || []);

  try {
    if (pool) {
      await pool.query(
        "UPDATE jobs SET title = ?, department = ?, location = ?, experience = ?, description = ?, responsibilities = ?, qualifications = ?, benefits = ?, status = ? WHERE id = ?",
        [title, department, location, experience, description, respJson, qualJson, benJson, status || "Open", id]
      );
    }
    io.emit("job_updated", { type: "update", id });
    return res.json({ success: true, message: "Job opening updated!" });
  } catch (err: any) {
    console.error("Update Job Error:", err);
    return res.status(500).json({ success: false, message: "Failed to update job" });
  }
});

// Admin toggle hiring status (Open / Closed)
app.patch("/api/admin/jobs/:id/status", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  const { status } = req.body;
  try {
    if (pool) {
      await pool.query("UPDATE jobs SET status = ? WHERE id = ?", [status, id]);
    }
    io.emit("job_updated", { type: "status", id, status });
    return res.json({ success: true, message: `Job hiring status set to ${status}` });
  } catch (err: any) {
    console.error("Toggle Job Status Error:", err);
    return res.status(500).json({ success: false, message: "Failed to toggle status" });
  }
});

// Admin delete job opening
app.delete("/api/admin/jobs/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    if (pool) {
      await pool.query("DELETE FROM jobs WHERE id = ?", [id]);
    }
    io.emit("job_updated", { type: "delete", id });
    return res.json({ success: true, message: "Job opening deleted" });
  } catch (err: any) {
    console.error("Delete Job Error:", err);
    return res.status(500).json({ success: false, message: "Failed to delete job" });
  }
});

// Submit Candidate Job Application (Public)
app.post("/api/jobs/apply", async (req, res) => {
  const { job_id, job_title, name, email, phone, experience, resume_url, portfolio_url } = req.body;
  if (!job_id || !name || !email || !phone || !experience || !resume_url) {
    return res.status(400).json({ success: false, message: "Please complete all required application fields and upload your resume PDF" });
  }

  if (!isValidName(name)) {
    return res.status(400).json({ success: false, message: "Please enter a valid candidate full name." });
  }

  if (!isValidEmail(email)) {
    return res.status(400).json({ success: false, message: "Please enter a valid email address." });
  }

  if (!isValidPhone(phone)) {
    return res.status(400).json({ success: false, message: "Please enter a valid 10-digit contact mobile number." });
  }

  const id = `APP-${Date.now().toString().slice(-6)}`;
  const appData = {
    id,
    job_id,
    job_title: job_title || "General Application",
    name,
    email,
    phone,
    experience,
    resume_url,
    portfolio_url: portfolio_url || "",
    created_at: new Date().toISOString(),
  };

  try {
    if (pool) {
      await pool.query(
        "INSERT INTO job_applications (id, job_id, job_title, name, email, phone, experience, resume_url, portfolio_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [id, job_id, job_title || "General Application", name, email, phone, experience, resume_url, portfolio_url || ""]
      );
    }
    io.to(ADMIN_ROOM).emit("new_job_application", appData);

    // Send admin email notification to registration@etmedia.in
    sendJobApplicationAdminNotificationEmail(appData).catch(err => console.error("Job application admin notification error:", err));

    return res.json({ success: true, application: appData, message: "Job application submitted successfully!" });
  } catch (err: any) {
    console.error("Job Application Error:", err);
    return res.status(500).json({ success: false, message: "Failed to submit application." });
  }
});

// Admin Get All Job Applications
app.get("/api/admin/job-applications", authenticateAdmin, async (req, res) => {
  try {
    if (pool) {
      const [rows]: any = await pool.query("SELECT * FROM job_applications ORDER BY created_at DESC");
      return res.json({ success: true, applications: rows });
    }
    return res.json({ success: true, applications: [] });
  } catch (err: any) {
    console.error("Fetch Job Applications Error:", err);
    return res.status(500).json({ success: false, message: "Failed to fetch job applications" });
  }
});

// Admin Delete Job Application
app.delete("/api/admin/job-applications/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    if (pool) {
      await pool.query("DELETE FROM job_applications WHERE id = ?", [id]);
    }
    return res.json({ success: true, message: "Applicant submission deleted" });
  } catch (err: any) {
    console.error("Delete Job Application Error:", err);
    return res.status(500).json({ success: false, message: "Failed to delete application" });
  }
});

// Admin Update Candidate Application Status
app.patch("/api/admin/job-applications/:id/status", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  const { status } = req.body;
  try {
    if (pool) {
      await pool.query("UPDATE job_applications SET status = ? WHERE id = ?", [status, id]);
    }
    io.to(ADMIN_ROOM).emit("job_application_updated", { id, status });
    return res.json({ success: true, message: `Candidate status updated to '${status}'` });
  } catch (err: any) {
    console.error("Update Candidate Application Status Error:", err);
    return res.status(500).json({ success: false, message: "Failed to update candidate status" });
  }
});


// ==========================================
// MEDIA GALLERY API ENDPOINTS
// ==========================================

// In-memory fallback store for media gallery items
let inMemoryGalleryItems: any[] = [
  {
    id: "GAL-101",
    title: "HR Excellence Leadership Awards Night",
    type: "photo",
    url: "https://images.unsplash.com/photo-1511578314322-379afb476865?auto=format&fit=crop&q=80&w=1200",
    thumbnail_url: "https://images.unsplash.com/photo-1511578314322-379afb476865?auto=format&fit=crop&q=80&w=600",
    category: "Awards",
    event_slug: "hr-excellence-awards",
    event_title: "HR Excellence & Leadership Conclave",
    aspect_ratio: "aspect-[16/9]",
    created_at: new Date().toISOString(),
  },
  {
    id: "GAL-102",
    title: "Enterprise AI & Tech Leaders Panel Discussion",
    type: "photo",
    url: "https://images.unsplash.com/photo-1475721027785-f74eccf877e2?auto=format&fit=crop&q=80&w=1200",
    thumbnail_url: "https://images.unsplash.com/photo-1475721027785-f74eccf877e2?auto=format&fit=crop&q=80&w=600",
    category: "Keynotes",
    event_slug: "enterprise-tech-conclave",
    event_title: "National Enterprise Tech & AI Summit",
    aspect_ratio: "aspect-[16/9]",
    created_at: new Date().toISOString(),
  },
];

// Get all gallery media items (Public with filter support)
app.get("/api/gallery", async (req, res) => {
  try {
    const { category, event_slug, type } = req.query;
    if (pool) {
      await ensureGalleryTable();
      let query = "SELECT * FROM gallery_items WHERE 1=1";
      const queryParams: any[] = [];

      if (category && category !== "all" && category !== "All") {
        query += " AND category = ?";
        queryParams.push(category);
      }

      if (event_slug && event_slug !== "all" && event_slug !== "All") {
        query += " AND event_slug = ?";
        queryParams.push(event_slug);
      }

      if (type && type !== "all" && type !== "All") {
        query += " AND type = ?";
        queryParams.push(type);
      }

      query += " ORDER BY created_at DESC";

      const [rows]: any = await pool.query(query, queryParams);
      if (Array.isArray(rows) && rows.length > 0) {
        return res.json({ success: true, items: rows });
      }
    }

    // Fallback to inMemoryGalleryItems
    let filtered = [...inMemoryGalleryItems];
    if (category && category !== "all" && category !== "All") {
      filtered = filtered.filter((i) => i.category === category);
    }
    if (event_slug && event_slug !== "all" && event_slug !== "All") {
      filtered = filtered.filter((i) => i.event_slug === event_slug);
    }
    if (type && type !== "all" && type !== "All") {
      filtered = filtered.filter((i) => i.type === type);
    }
    return res.json({ success: true, items: filtered });
  } catch (err: any) {
    console.error("Fetch Gallery Error:", err);
    return res.json({ success: true, items: inMemoryGalleryItems });
  }
});

// Admin Create / Upload Gallery Media Item
app.post("/api/admin/gallery", authenticateAdmin, async (req, res) => {
  let { title, type, url, thumbnail_url, category, event_slug, event_title, aspect_ratio } = req.body;
  if (!title || !url) {
    return res.status(400).json({ success: false, message: "Media Title and URL are required" });
  }

  url = saveBase64Image(url);
  thumbnail_url = saveBase64Image(thumbnail_url || url);

  const id = `GAL-${Date.now().toString().slice(-6)}`;
  const newItem = {
    id,
    title,
    type: type || "photo",
    url,
    thumbnail_url: thumbnail_url || url,
    category: category || "Keynotes",
    event_slug: event_slug || "all",
    event_title: event_title || "All Events",
    aspect_ratio: aspect_ratio || "aspect-[16/9]",
    created_at: new Date().toISOString(),
  };

  try {
    if (pool) {
      await ensureGalleryTable();
      await pool.query(
        "INSERT INTO gallery_items (id, title, type, url, thumbnail_url, category, event_slug, event_title, aspect_ratio) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
          id,
          title,
          type || "photo",
          url,
          thumbnail_url || url,
          category || "Keynotes",
          event_slug || "all",
          event_title || "All Events",
          aspect_ratio || "aspect-[16/9]",
        ]
      );
    }
  } catch (err: any) {
    console.error("Create Gallery Database Insert Error:", err);
  }

  inMemoryGalleryItems = [newItem, ...inMemoryGalleryItems.filter((i) => i.id !== id)];
  io.emit("gallery_updated", { type: "add", item: newItem });
  return res.json({ success: true, item: newItem, message: "Gallery item published successfully!" });
});

// Admin Update Gallery Media Item
app.put("/api/admin/gallery/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  let { title, type, url, thumbnail_url, category, event_slug, event_title, aspect_ratio } = req.body;

  url = saveBase64Image(url);
  thumbnail_url = saveBase64Image(thumbnail_url || url);

  const updatedItem = {
    id,
    title,
    type: type || "photo",
    url,
    thumbnail_url: thumbnail_url || url,
    category: category || "Keynotes",
    event_slug: event_slug || "all",
    event_title: event_title || "All Events",
    aspect_ratio: aspect_ratio || "aspect-[16/9]",
    created_at: new Date().toISOString(),
  };

  try {
    if (pool) {
      await ensureGalleryTable();
      await pool.query(
        "UPDATE gallery_items SET title = ?, type = ?, url = ?, thumbnail_url = ?, category = ?, event_slug = ?, event_title = ?, aspect_ratio = ? WHERE id = ?",
        [
          title,
          type || "photo",
          url,
          thumbnail_url || url,
          category || "Keynotes",
          event_slug || "all",
          event_title || "All Events",
          aspect_ratio || "aspect-[16/9]",
          id,
        ]
      );
    }
  } catch (err: any) {
    console.error("Update Gallery Item Error:", err);
  }

  inMemoryGalleryItems = inMemoryGalleryItems.map((i) => (i.id === id ? { ...i, ...updatedItem } : i));
  io.emit("gallery_updated", { type: "update", id, item: updatedItem });
  return res.json({ success: true, item: updatedItem, message: "Gallery item updated successfully!" });
});

// Admin Delete Gallery Media Item
app.delete("/api/admin/gallery/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    if (pool) {
      await ensureGalleryTable();
      await pool.query("DELETE FROM gallery_items WHERE id = ?", [id]);
    }
  } catch (err: any) {
    console.error("Delete Gallery Item Error:", err);
  }

  inMemoryGalleryItems = inMemoryGalleryItems.filter((i) => i.id !== id);
  io.emit("gallery_updated", { type: "delete", id });
  return res.json({ success: true, message: "Gallery item deleted" });
});

// ==========================================
// TESTIMONIALS & INSTAGRAM HELPER API ENDPOINTS
// ==========================================

// Helper API to resolve Instagram Reel / Post High-Res Thumbnail
app.get("/api/admin/instagram-thumbnail", async (req, res) => {
  const urlParam = (req.query.url as string) || "";
  if (!urlParam) {
    return res.status(400).json({ success: false, message: "URL parameter is required" });
  }

  try {
    let reelId = "";
    if (urlParam.includes("/reel/")) {
      reelId = urlParam.split("/reel/")[1]?.split("/")[0] || "";
    } else if (urlParam.includes("/p/")) {
      reelId = urlParam.split("/p/")[1]?.split("/")[0] || "";
    } else if (urlParam.includes("/tv/")) {
      reelId = urlParam.split("/tv/")[1]?.split("/")[0] || "";
    }

    if (!reelId && urlParam.match(/([A-Za-z0-9_-]{10,})/)) {
      reelId = urlParam.match(/([A-Za-z0-9_-]{10,})/)?.[1] || "";
    }

    if (!reelId) {
      return res.status(400).json({ success: false, message: "Invalid Instagram Reel / Post URL" });
    }

    const directMediaUrl = `https://www.instagram.com/p/${reelId}/media/?size=l`;
    const embedUrl = `https://www.instagram.com/reel/${reelId}/embed`;

    return res.json({
      success: true,
      reelId,
      embedUrl,
      thumbnailUrl: directMediaUrl,
    });
  } catch (err: any) {
    console.error("Instagram Thumbnail Fetch Error:", err);
    return res.status(500).json({ success: false, message: "Failed to extract Instagram thumbnail" });
  }
});

// Get all testimonials (Public)
app.get("/api/testimonials", async (req, res) => {
  try {
    if (pool) {
      await ensureNewAdminTables();
      const [rows]: any = await pool.query("SELECT * FROM testimonials ORDER BY is_featured DESC, created_at DESC");
      return res.json({ success: true, testimonials: rows });
    }
    return res.json({ success: true, testimonials: [] });
  } catch (err: any) {
    console.error("Fetch Testimonials Error:", err);
    return res.status(500).json({ success: false, message: "Failed to fetch testimonials" });
  }
});

// Admin create testimonial
app.post("/api/admin/testimonials", authenticateAdmin, async (req, res) => {
  const { name, designation, company, quote, avatar, rating, is_featured, video_url, video_platform } = req.body;
  if (!name || !designation || !company || !quote) {
    return res.status(400).json({ success: false, message: "Name, designation, company, and quote are required" });
  }

  const id = `TST-${Date.now().toString().slice(-6)}`;
  try {
    if (pool) {
      await ensureNewAdminTables();
      await pool.query(
        "INSERT INTO testimonials (id, name, designation, company, quote, avatar, rating, is_featured, video_url, video_platform) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [id, name, designation, company, quote, avatar || "", rating || 5, is_featured ? 1 : 0, video_url || "", video_platform || "youtube"]
      );
    }
    const newTest = {
      id,
      name,
      designation,
      company,
      quote,
      avatar,
      rating: rating || 5,
      is_featured: is_featured ? 1 : 0,
      video_url: video_url || "",
      video_platform: video_platform || "youtube",
      created_at: new Date()
    };
    io.emit("testimonial_updated", { type: "add", testimonial: newTest });
    return res.json({ success: true, testimonial: newTest, message: "Testimonial created successfully!" });
  } catch (err: any) {
    console.error("Create Testimonial Error:", err);
    return res.status(500).json({ success: false, message: "Failed to create testimonial" });
  }
});

// Admin update testimonial
app.put("/api/admin/testimonials/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  const { name, designation, company, quote, avatar, rating, is_featured, video_url, video_platform } = req.body;

  try {
    if (pool) {
      await ensureNewAdminTables();
      await pool.query(
        "UPDATE testimonials SET name = ?, designation = ?, company = ?, quote = ?, avatar = ?, rating = ?, is_featured = ?, video_url = ?, video_platform = ? WHERE id = ?",
        [name, designation, company, quote, avatar || "", rating || 5, is_featured ? 1 : 0, video_url || "", video_platform || "youtube", id]
      );
    }
    io.emit("testimonial_updated", { type: "update", id });
    return res.json({ success: true, message: "Testimonial updated successfully!" });
  } catch (err: any) {
    console.error("Update Testimonial Error:", err);
    return res.status(500).json({ success: false, message: "Failed to update testimonial" });
  }
});

// Admin delete testimonial
app.delete("/api/admin/testimonials/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    if (pool) {
      await ensureNewAdminTables();
      await pool.query("DELETE FROM testimonials WHERE id = ?", [id]);
    }
    io.emit("testimonial_updated", { type: "delete", id });
    return res.json({ success: true, message: "Testimonial deleted successfully" });
  } catch (err: any) {
    console.error("Delete Testimonial Error:", err);
    return res.status(500).json({ success: false, message: "Failed to delete testimonial" });
  }
});

// ==========================================
// SECTOR FOCUS (INDUSTRIES WE SERVE) API ENDPOINTS
// ==========================================

// Get all sectors (Public)
app.get("/api/sectors", async (req, res) => {
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  try {
    if (pool) {
      await ensureSectorsTable();
      const [rows]: any = await pool.query("SELECT * FROM sectors ORDER BY priority ASC, created_at ASC");
      return res.json({ success: true, sectors: rows, data: rows });
    }
    return res.json({ success: true, sectors: [], data: [] });
  } catch (err: any) {
    console.error("Fetch Sectors Error:", err);
    return res.status(500).json({ success: false, message: "Failed to fetch sectors" });
  }
});

// Admin create sector
app.post("/api/admin/sectors", authenticateAdmin, async (req, res) => {
  const { title, description, icon, tag, priority, status } = req.body;
  if (!title || !description) {
    return res.status(400).json({ success: false, message: "Sector title and description are required" });
  }

  const id = `SEC-${Date.now().toString().slice(-6)}`;
  try {
    if (pool) {
      await ensureSectorsTable();
      await pool.query(
        "INSERT INTO sectors (id, title, description, icon, tag, priority, status) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [id, title, description, icon || "TrendingUp", tag || "C-Suite Conclave", priority || 0, status || "Active"]
      );
    }
    const newSector = { id, title, description, icon: icon || "TrendingUp", tag: tag || "C-Suite Conclave", priority: priority || 0, status: status || "Active", created_at: new Date() };
    io.emit("sector_updated", { type: "add", sector: newSector });
    return res.json({ success: true, sector: newSector, message: "Sector focus created successfully!" });
  } catch (err: any) {
    console.error("Create Sector Error:", err);
    return res.status(500).json({ success: false, message: "Failed to create sector focus item" });
  }
});

// Admin update sector
app.put("/api/admin/sectors/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  const { title, description, icon, tag, priority, status } = req.body;

  try {
    if (pool) {
      await ensureSectorsTable();
      await pool.query(
        "UPDATE sectors SET title = ?, description = ?, icon = ?, tag = ?, priority = ?, status = ? WHERE id = ?",
        [title, description, icon || "TrendingUp", tag || "C-Suite Conclave", priority || 0, status || "Active", id]
      );
    }
    io.emit("sector_updated", { type: "update", id });
    return res.json({ success: true, message: "Sector updated successfully!" });
  } catch (err: any) {
    console.error("Update Sector Error:", err);
    return res.status(500).json({ success: false, message: "Failed to update sector" });
  }
});

// Admin delete sector
app.delete("/api/admin/sectors/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    if (pool) {
      await ensureSectorsTable();
      await pool.query("DELETE FROM sectors WHERE id = ?", [id]);
    }
    io.emit("sector_updated", { type: "delete", id });
    return res.json({ success: true, message: "Sector deleted successfully" });
  } catch (err: any) {
    console.error("Delete Sector Error:", err);
    return res.status(500).json({ success: false, message: "Failed to delete sector" });
  }
});

// ==========================================
// NEWSLETTER SUBSCRIBERS API ENDPOINTS
// ==========================================

// Subscribe to newsletter (Public)
app.post("/api/newsletter/subscribe", async (req, res) => {
  const { email, source } = req.body;
  if (!email || !isValidEmail(email)) {
    return res.status(400).json({ success: false, message: "Valid email address is required (e.g. name@company.com)" });
  }

  const id = `SUB-${Date.now().toString().slice(-6)}`;
  try {
    if (pool) {
      await ensureNewAdminTables();
      await pool.query(
        "INSERT INTO newsletter_subscribers (id, email, source) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE email=email",
        [id, email.trim(), source || "Website Footer"]
      );
    }
    const newSub = { id, email: email.trim(), source: source || "Website Footer", created_at: new Date() };
    io.to(ADMIN_ROOM).emit("new_newsletter_subscriber", { subscriber: newSub, ...newSub });
    sendNewsletterAdminNotificationEmail({ id, email: email.trim(), source: source || "Website Footer" }).catch(() => {});
    return res.json({ success: true, message: "Subscribed to Executive Talks newsletter!", subscriber: newSub });
  } catch (err: any) {
    console.error("Newsletter Subscribe Error:", err);
    return res.status(500).json({ success: false, message: "Failed to subscribe" });
  }
});

// ==========================================
// EXECUTIVE MEMBERSHIPS API ENDPOINTS
// ==========================================

// Submit Executive Membership Application (Public)
app.post("/api/memberships", async (req, res) => {
  const {
    full_name,
    email,
    phone,
    designation,
    company,
    city,
    membership_tier,
    industry,
    objectives,
    attendance_count,
    notes,
  } = req.body;

  if (!full_name || !email) {
    return res.status(400).json({ success: false, message: "Full Name and Official Email are required." });
  }

  if (!isValidEmail(email)) {
    return res.status(400).json({ success: false, message: "Please enter a valid official email address." });
  }

  if (!isValidName(full_name)) {
    return res.status(400).json({ success: false, message: "Please enter a valid Full Name." });
  }

  if (phone && phone !== "N/A" && !isValidPhone(phone)) {
    return res.status(400).json({ success: false, message: "Please enter a valid 10-digit mobile number." });
  }

  const id = `MBR-${Date.now().toString().slice(-6)}`;
  const timestamp = new Date().toISOString();

  const membershipData = {
    id,
    full_name,
    email,
    phone: phone || "N/A",
    designation: designation || "Executive Leader",
    company: company || "Organization",
    city: city || "N/A",
    membership_tier: membership_tier || "Executive Council",
    industry: industry || "Technology & Business",
    objectives: objectives || "",
    attendance_count: attendance_count || "3-5 Summits / Year",
    notes: notes || "",
    status: "Pending",
    created_at: timestamp,
  };

  try {
    if (pool) {
      await ensureNewAdminTables();
      await pool.query(
        `INSERT INTO memberships (
          id, full_name, email, phone, designation, company, city, membership_tier, industry, objectives, attendance_count, notes, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          full_name,
          email,
          phone || "N/A",
          designation || "Executive Leader",
          company || "Organization",
          city || "N/A",
          membership_tier || "Executive Council",
          industry || "Technology & Business",
          objectives || "",
          attendance_count || "3-5 Summits / Year",
          notes || "",
          "Pending",
        ]
      );
    }

    io.to(ADMIN_ROOM).emit("new_membership_application", membershipData);

    // Send admin email notification to registration@etmedia.in
    sendMembershipAdminNotificationEmail(membershipData).catch((err) =>
      console.error("Membership admin notification error:", err)
    );

    return res.status(201).json({
      success: true,
      message: "Membership application submitted successfully!",
      membership: membershipData,
    });
  } catch (err: any) {
    console.error("Membership Application DB Error:", err);
    return res.status(500).json({ success: false, message: "Failed to process membership application." });
  }
});

// Admin Get All Membership Applications
app.get("/api/admin/memberships", authenticateAdmin, async (_req, res) => {
  try {
    if (pool) {
      await ensureNewAdminTables();
      const [rows]: any = await pool.query("SELECT * FROM memberships ORDER BY created_at DESC");
      return res.json({ success: true, memberships: rows });
    }
    return res.json({ success: true, memberships: [] });
  } catch (err: any) {
    console.error("Fetch Memberships Error:", err);
    return res.status(500).json({ success: false, message: "Failed to fetch membership applications" });
  }
});

// Admin Delete Membership Application
app.delete("/api/admin/memberships/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    if (pool) {
      await ensureNewAdminTables();
      await pool.query("DELETE FROM memberships WHERE id = ?", [id]);
    }
    return res.json({ success: true, message: "Membership record deleted" });
  } catch (err: any) {
    console.error("Delete Membership Error:", err);
    return res.status(500).json({ success: false, message: "Failed to delete membership record" });
  }
});

// Admin fetch newsletter subscribers
app.get("/api/admin/newsletter", authenticateAdmin, async (req, res) => {
  try {
    if (pool) {
      await ensureNewAdminTables();
      const [rows]: any = await pool.query("SELECT * FROM newsletter_subscribers ORDER BY created_at DESC");
      return res.json({ success: true, subscribers: rows });
    }
    return res.json({ success: true, subscribers: [] });
  } catch (err: any) {
    console.error("Fetch Newsletter Error:", err);
    return res.status(500).json({ success: false, message: "Failed to fetch subscribers" });
  }
});

// Admin delete newsletter subscriber
app.delete("/api/admin/newsletter/:id", authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    if (pool) {
      await ensureNewAdminTables();
      await pool.query("DELETE FROM newsletter_subscribers WHERE id = ?", [id]);
    }
    return res.json({ success: true, message: "Subscriber deleted" });
  } catch (err: any) {
    console.error("Delete Subscriber Error:", err);
    return res.status(500).json({ success: false, message: "Failed to delete subscriber" });
  }
});

// Admin export newsletter subscribers (CSV)
app.get("/api/admin/newsletter/export", authenticateAdmin, async (_req, res) => {
  try {
    let rows: any[] = [];
    if (pool) {
      await ensureNewAdminTables();
      const [data]: any = await pool.query("SELECT * FROM newsletter_subscribers ORDER BY created_at DESC");
      rows = data;
    }
    
    let csv = "ID,Email,Source,Subscribed At\n";
    for (const r of rows) {
      const dateStr = r.created_at ? new Date(r.created_at).toISOString() : "";
      csv += `"${r.id}","${r.email}","${r.source || "Website Footer"}","${dateStr}"\n`;
    }

    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", `attachment; filename=newsletter_subscribers_${Date.now()}.csv`);
    return res.send(csv);
  } catch (err: any) {
    console.error("Export Newsletter Error:", err);
    return res.status(500).json({ success: false, message: "Failed to export newsletter subscribers" });
  }
});


// ==========================================
// SEO META TAGS & DYNAMIC SITEMAP API ENDPOINTS
// ==========================================

// Dynamic Sitemap.xml Generator (Public & Google Search Console)
app.get(["/sitemap.xml", "/api/sitemap.xml"], async (req, res) => {
  try {
    const baseUrl = (process.env.PUBLIC_URL || process.env.SITE_URL || "https://www.executivetalksmedia.in").replace(/\/$/, "");
    const staticPages = [
      { url: "", changefreq: "daily", priority: "1.0" },
      { url: "/events", changefreq: "daily", priority: "0.95" },
      { url: "/about", changefreq: "monthly", priority: "0.85" },
      { url: "/magazine", changefreq: "weekly", priority: "0.85" },
      { url: "/partner", changefreq: "monthly", priority: "0.80" },
      { url: "/membership", changefreq: "monthly", priority: "0.80" },
      { url: "/delegate-registration", changefreq: "monthly", priority: "0.80" },
      { url: "/careers", changefreq: "weekly", priority: "0.75" },
      { url: "/gallery", changefreq: "weekly", priority: "0.75" },
      { url: "/contact", changefreq: "monthly", priority: "0.70" },
    ];

    let dynamicUrls: { url: string; changefreq: string; priority: string; lastmod?: string }[] = [];

    if (pool) {
      // 1. Published Events from DB
      try {
        const [events]: any = await pool.query("SELECT slug, updated_at, created_at FROM events WHERE status != 'draft'");
        if (Array.isArray(events)) {
          events.forEach((evt) => {
            if (evt.slug) {
              const lastmod = evt.updated_at || evt.created_at ? new Date(evt.updated_at || evt.created_at).toISOString().split("T")[0] : undefined;
              dynamicUrls.push({
                url: `/events/${evt.slug}`,
                changefreq: "weekly",
                priority: "0.90",
                lastmod,
              });
              dynamicUrls.push({
                url: `/events/${evt.slug}/register`,
                changefreq: "weekly",
                priority: "0.85",
                lastmod,
              });
            }
          });
        }
      } catch (evtErr) {
        console.warn("[Sitemap] Error fetching events for sitemap:", evtErr);
      }
    }

    const todayIso = new Date().toISOString().split("T")[0];
    let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
    xml += `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.sitemaps.org/schemas/sitemap/0.9 http://www.sitemaps.org/schemas/sitemap/0.9/sitemap.xsd">\n`;

    for (const p of staticPages) {
      xml += `  <url>\n`;
      xml += `    <loc>${baseUrl}${p.url}</loc>\n`;
      xml += `    <lastmod>${todayIso}</lastmod>\n`;
      xml += `    <changefreq>${p.changefreq}</changefreq>\n`;
      xml += `    <priority>${p.priority}</priority>\n`;
      xml += `  </url>\n`;
    }

    for (const d of dynamicUrls) {
      xml += `  <url>\n`;
      xml += `    <loc>${baseUrl}${d.url}</loc>\n`;
      if (d.lastmod) {
        xml += `    <lastmod>${d.lastmod}</lastmod>\n`;
      }
      xml += `    <changefreq>${d.changefreq}</changefreq>\n`;
      xml += `    <priority>${d.priority}</priority>\n`;
      xml += `  </url>\n`;
    }

    xml += `</urlset>`;

    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    return res.status(200).send(xml);
  } catch (err: any) {
    console.error("[Sitemap] Error generating sitemap:", err);
    return res.status(500).send("Error generating sitemap");
  }
});

// Dynamic Robots.txt (Public & Crawlers)
app.get(["/robots.txt", "/api/robots.txt"], (_req, res) => {
  const baseUrl = (process.env.PUBLIC_URL || process.env.SITE_URL || "https://www.executivetalksmedia.in").replace(/\/$/, "");
  const robotsContent = `User-agent: *
Allow: /
Disallow: /admin
Disallow: /admin/
Disallow: /api/admin/

User-agent: Googlebot
Allow: /

User-agent: Googlebot-Image
Allow: /

User-agent: Bingbot
Allow: /

User-agent: Twitterbot
Allow: /

User-agent: facebookexternalhit
Allow: /

Sitemap: ${baseUrl}/sitemap.xml
`;
  res.setHeader("Content-Type", "text/plain");
  return res.status(200).send(robotsContent);
});
// Google Search Console Site Ownership Verification File
app.get(["/google736712b10fdf4584.html", "/api/google736712b10fdf4584.html"], (_req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  return res.status(200).send("google-site-verification: google736712b10fdf4584.html");
});

// Generic Google Verification File Handler
app.get(/^\/google[a-zA-Z0-9_-]+\.html$/, (req, res) => {
  const filename = path.basename(req.path);
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  return res.status(200).send(`google-site-verification: ${filename}`);
});

// Get all SEO meta tags (Public)
app.get("/api/seo", async (_req, res) => {
  try {
    if (pool) {
      await ensureNewAdminTables();
      const [rows]: any = await pool.query("SELECT * FROM seo_settings");
      return res.json({ success: true, seo: rows });
    }
    return res.json({ success: true, seo: [] });
  } catch (err: any) {
    console.error("Fetch SEO Error:", err);
    return res.status(500).json({ success: false, message: "Failed to fetch SEO settings" });
  }
});

// Get single page SEO meta tag (Public)
app.get("/api/seo/:page_key", async (req, res) => {
  const { page_key } = req.params;
  try {
    if (pool) {
      await ensureNewAdminTables();
      const [rows]: any = await pool.query("SELECT * FROM seo_settings WHERE page_key = ? LIMIT 1", [page_key]);
      if (rows.length > 0) {
        return res.json({ success: true, seo: rows[0] });
      }
    }
    return res.json({ success: true, seo: null });
  } catch (err: any) {
    console.error("Fetch Single SEO Error:", err);
    return res.status(500).json({ success: false, message: "Failed to fetch page SEO" });
  }
});

// Admin update SEO meta tag
app.put("/api/admin/seo/:page_key", authenticateAdmin, async (req, res) => {
  const { page_key } = req.params;
  const { title, description, keywords, og_image } = req.body;
  try {
    if (pool) {
      await ensureNewAdminTables();
      await pool.query(
        "INSERT INTO seo_settings (page_key, title, description, keywords, og_image) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE title=?, description=?, keywords=?, og_image=?",
        [page_key, title, description, keywords || "", og_image || "", title, description, keywords || "", og_image || ""]
      );
    }
    return res.json({ success: true, message: `SEO meta tags updated for page '${page_key}'` });
  } catch (err: any) {
    console.error("Update SEO Error:", err);
    return res.status(500).json({ success: false, message: "Failed to update SEO settings" });
  }
});

// ==========================================
// ADMIN USERS MANAGEMENT API ENDPOINTS
// ==========================================

// Admin get list of admin users

const ALLOWED_ADMIN_ROLES = new Set(["admin", "super_admin", "scanner", "subadmin", "gate_staff"]);
function normalizeAdminRole(role: any): string | null {
  const r = String(role || "admin").trim();
  return ALLOWED_ADMIN_ROLES.has(r) ? r : null;
}

app.get("/api/admin/users", authenticateAdmin, requireRole(FULL_ADMIN_ROLES), async (req, res) => {
  try {
    if (pool) {
      const [rows]: any = await pool.query("SELECT id, name, email, role, created_at FROM admins ORDER BY created_at DESC");
      return res.json({ success: true, users: rows });
    }
    return res.json({ success: true, users: [] });
  } catch (err: any) {
    console.error("Fetch Admin Users Error:", err);
    return res.status(500).json({ success: false, message: "Failed to fetch admin users" });
  }
});

// Admin create new admin user
app.post("/api/admin/users", authenticateAdmin, requireRole(FULL_ADMIN_ROLES), async (req, res) => {
  const { name, email, password } = req.body;
  const role = normalizeAdminRole(req.body.role);
  if (!role) {
    return res.status(400).json({ success: false, message: "Invalid admin role." });
  }
  if (!name || !email || !password) {
    return res.status(400).json({ success: false, message: "Name, email, and password are required" });
  }

  if (!isValidEmail(email)) {
    return res.status(400).json({ success: false, message: "Please enter a valid official email address." });
  }

  if (!isValidName(name)) {
    return res.status(400).json({ success: false, message: "Please enter a valid Admin Name." });
  }

  if (typeof password !== "string" || password.length < 8) {
    return res.status(400).json({ success: false, message: "Password must be at least 8 characters long." });
  }

  try {
    if (pool) {
      const hashedPassword = await bcrypt.hash(password, 10);
      await pool.query(
        "INSERT INTO admins (name, email, password, role) VALUES (?, ?, ?, ?)",
        [name, String(email).toLowerCase().trim(), hashedPassword, role]
      );
    }
    return res.json({ success: true, message: `Admin user '${name}' created successfully!` });
  } catch (err: any) {
    console.error("Create Admin User Error:", err);
    return res.status(500).json({ success: false, message: "Failed to create admin user" });
  }
});

// Admin update admin user
app.put("/api/admin/users/:id", authenticateAdmin, requireRole(FULL_ADMIN_ROLES), async (req, res) => {
  const { id } = req.params;
  const { name, email, password } = req.body;
  const role = normalizeAdminRole(req.body.role);
  if (!role) {
    return res.status(400).json({ success: false, message: "Invalid admin role." });
  }
  if (!name || !email) {
    return res.status(400).json({ success: false, message: "Name and email are required" });
  }

  if (!isValidEmail(email)) {
    return res.status(400).json({ success: false, message: "Please enter a valid official email address." });
  }

  if (!isValidName(name)) {
    return res.status(400).json({ success: false, message: "Please enter a valid Admin Name." });
  }

  try {
    if (pool) {
      if (password && typeof password === "string" && password.trim().length > 0) {
        if (password.length < 8) {
          return res.status(400).json({ success: false, message: "Password must be at least 8 characters long." });
        }
        const hashedPassword = await bcrypt.hash(password, 10);
        await pool.query(
          "UPDATE admins SET name = ?, email = ?, password = ?, role = ? WHERE id = ?",
          [name, email, hashedPassword, role, id]
        );
      } else {
        await pool.query(
          "UPDATE admins SET name = ?, email = ?, role = ? WHERE id = ?",
          [name, email, role, id]
        );
      }
      invalidateAdminAccountCache();
    }
    return res.json({ success: true, message: `Admin account '${name}' updated successfully!` });
  } catch (err: any) {
    console.error("Update Admin User Error:", err);
    return res.status(500).json({ success: false, message: "Failed to update admin user" });
  }
});

// Admin delete admin user
app.delete("/api/admin/users/:id", authenticateAdmin, requireRole(FULL_ADMIN_ROLES), async (req, res) => {
  const { id } = req.params;
  if (String((req as any).admin?.id) === String(id)) {
    return res.status(400).json({ success: false, message: "You cannot delete your own admin account." });
  }
  try {
    if (pool) {
      await pool.query("DELETE FROM admins WHERE id = ?", [id]);
      invalidateAdminAccountCache();
    }
    return res.json({ success: true, message: "Admin user deleted" });
  } catch (err: any) {
    console.error("Delete Admin User Error:", err);
    return res.status(500).json({ success: false, message: "Failed to delete admin user" });
  }
});

// ==========================================
// WEBSITE SETTINGS API ENDPOINTS
// ==========================================

// Get site settings (Public)
app.get("/api/settings", async (req, res) => {
  try {
    if (pool) {
      await ensureNewAdminTables();
      const [rows]: any = await pool.query("SELECT * FROM website_settings");
      const settingsMap: Record<string, string> = {};
      for (const row of rows) {
        settingsMap[row.setting_key] = row.setting_value;
      }
      return res.json({ success: true, settings: settingsMap });
    }
    return res.json({ success: true, settings: {} });
  } catch (err: any) {
    console.error("Fetch Settings Error:", err);
    return res.status(500).json({ success: false, message: "Failed to fetch settings" });
  }
});

// Admin update site settings
app.put("/api/admin/settings", authenticateAdmin, async (req, res) => {
  const settingsObj = req.body;
  try {
    if (pool && settingsObj && typeof settingsObj === "object") {
      await ensureNewAdminTables();
      const entries = Object.entries(settingsObj);
      for (const [key, val] of entries) {
        if (key && val !== undefined && val !== null) {
          await pool.query(
            "INSERT INTO website_settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = ?",
            [String(key), String(val), String(val)]
          );
        }
      }
    }
    io.emit("settings_updated", settingsObj);
    return res.json({ success: true, message: "Website settings updated successfully!" });
  } catch (err: any) {
    console.error("Update Settings Error:", err);
    return res.status(500).json({ success: false, message: "Failed to update settings" });
  }
});

// ==========================================
// VISITOR ANALYTICS API ENDPOINTS
// ==========================================

// Track Pageview (Public)
app.post("/api/analytics/track", async (req, res) => {
  try {
    const pagePath = req.body?.path || "/";
    const ip = (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").toString().split(",")[0];
    if (pool) {
      await pool.query(
        "INSERT INTO site_pageviews (page_path, ip_address) VALUES (?, ?)",
        [pagePath.substring(0, 255), ip.substring(0, 100)]
      );
    }
    return res.json({ success: true });
  } catch (err) {
    return res.json({ success: true });
  }
});

// Admin Get Visitor Analytics (100% Real Database Pageviews)
app.get("/api/admin/analytics/visitors", authenticateAdmin, async (req, res) => {
  try {
    let totalPageviews = 0;
    let weeklyVisitors = 0;
    const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const dailyTraffic: { day: string; date: string; count: number }[] = [];

    // Initialize map for the last 7 days ending today
    const last7DaysMap: Record<string, { day: string; date: string; count: number }> = {};
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const isoDate = d.toISOString().split("T")[0];
      const dayName = dayNames[d.getDay()];
      last7DaysMap[isoDate] = { day: dayName, date: isoDate, count: 0 };
    }

    if (pool) {
      // Ensure table exists
      await pool.query(`
        CREATE TABLE IF NOT EXISTS site_pageviews (
          id INT AUTO_INCREMENT PRIMARY KEY,
          page_path VARCHAR(255),
          ip_address VARCHAR(100),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `).catch(() => {});

      const [totalRows]: any = await pool.query("SELECT COUNT(*) as count FROM site_pageviews");
      totalPageviews = Number(totalRows[0]?.count || 0);

      const [recentRows]: any = await pool.query(
        "SELECT DATE(created_at) as log_date, COUNT(*) as count FROM site_pageviews WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL 6 DAY) GROUP BY DATE(created_at) ORDER BY log_date ASC"
      );

      if (Array.isArray(recentRows)) {
        for (const row of recentRows) {
          const dateStr = typeof row.log_date === "string"
            ? row.log_date.substring(0, 10)
            : (row.log_date instanceof Date ? row.log_date.toISOString().split("T")[0] : "");
          if (dateStr && last7DaysMap[dateStr]) {
            last7DaysMap[dateStr].count = Number(row.count || 0);
          }
        }
      }
    }

    Object.values(last7DaysMap).forEach((item) => {
      dailyTraffic.push(item);
      weeklyVisitors += item.count;
    });

    // If total pageviews exists but dates fall slightly outside 6-day window, ensure weeklyVisitors is at least totalPageviews
    if (weeklyVisitors === 0 && totalPageviews > 0) {
      weeklyVisitors = totalPageviews;
      if (dailyTraffic.length > 0) {
        dailyTraffic[dailyTraffic.length - 1].count = totalPageviews;
      }
    }

    const avgDaily = Math.round(weeklyVisitors / 7);

    return res.json({
      success: true,
      weeklyVisitors,
      avgDailyVisitors: avgDaily,
      totalPageviews,
      dailyTraffic,
    });
  } catch (err) {
    console.error("Admin Analytics Error:", err);
    return res.json({
      success: true,
      weeklyVisitors: 0,
      avgDailyVisitors: 0,
      totalPageviews: 0,
      dailyTraffic: [],
    });
  }
});

// =========================================================================
// REGISTER PROMOTION BAR & BADGE TEMPLATES API ENDPOINTS
// =========================================================================

// 1. Get all promotion templates (optionally filtered by eventId)
app.get("/api/promotion-templates", async (req, res) => {
  try {
    if (!pool) return res.json({ success: true, templates: DEFAULT_PROMOTION_TEMPLATES });
    await ensurePromotionTemplatesTable();
    const { eventId, slug } = req.query as { eventId?: string; slug?: string };

    let query = "SELECT * FROM promotion_templates";
    let params: any[] = [];

    if (eventId && eventId !== "all") {
      query += " WHERE event_id = ? OR event_id = 'all' OR event_slug = ?";
      params = [eventId, slug || eventId];
    }

    query += " ORDER BY is_active DESC, created_at ASC";

    const [rows]: any = await pool.query(query, params);
    if (!rows || rows.length === 0) {
      return res.json({ success: true, templates: DEFAULT_PROMOTION_TEMPLATES });
    }
    const templates = rows.map((r: any) => {
      let parsedHighlights = [];
      try {
        parsedHighlights = typeof r.highlights === "string" ? JSON.parse(r.highlights) : r.highlights;
      } catch (e) {
        parsedHighlights = (r.highlights || "").split(",").map((s: string) => s.trim()).filter(Boolean);
      }
      return {
        ...r,
        event_id: r.event_id || "all",
        event_slug: r.event_slug || "all",
        highlights: parsedHighlights || [],
        is_active: r.is_active === 1 || r.is_active === true,
      };
    });
    return res.json({ success: true, templates });
  } catch (err: any) {
    console.error("[API] Error fetching promotion templates:", err);
    return res.json({ success: true, templates: DEFAULT_PROMOTION_TEMPLATES });
  }
});

// 2. Get active promotion template (for user badges & passes based on eventId / slug)
app.get("/api/promotion-templates/active", async (req, res) => {
  try {
    if (!pool) return res.json({ success: true, template: DEFAULT_PROMOTION_TEMPLATES[0] });
    await ensurePromotionTemplatesTable();
    const { eventId, slug } = req.query as { eventId?: string; slug?: string };

    let activeItem: any = null;

    const targetEvent = eventId && eventId !== "all" ? eventId : null;
    const targetSlug = slug && slug !== "all" ? slug : null;

    // 1. Try to find active template specifically matched to eventId or slug
    if (targetEvent || targetSlug) {
      const [eventRows]: any = await pool.query(
        "SELECT * FROM promotion_templates WHERE is_active = 1 AND (event_id = ? OR event_slug = ? OR event_id = ? OR event_slug = ?) LIMIT 1",
        [targetEvent || "", targetSlug || "", targetSlug || "", targetEvent || ""]
      );
      if (eventRows && eventRows.length > 0) {
        activeItem = eventRows[0];
      }
    }

    // 2. Fallback to active template assigned globally (event_id = 'all') or any active template
    if (!activeItem) {
      const [rows]: any = await pool.query(
        "SELECT * FROM promotion_templates WHERE is_active = 1 ORDER BY (event_id = 'all' OR event_slug = 'all') DESC, created_at DESC LIMIT 1"
      );
      activeItem = rows && rows.length > 0 ? rows[0] : null;
    }

    // 3. Fallback to first available template or default purple orbit template
    if (!activeItem) {
      const [anyRows]: any = await pool.query("SELECT * FROM promotion_templates ORDER BY created_at ASC LIMIT 1");
      activeItem = anyRows && anyRows.length > 0 ? anyRows[0] : (DEFAULT_PROMOTION_TEMPLATES.find(t => t.theme_style === "hr-recall-purple") || DEFAULT_PROMOTION_TEMPLATES[0]);
    }

    // Query actual event details to inject live date and venue configured by Admin
    let liveEventDate = "";
    let liveEventVenue = "";
    let liveEventCity = "";
    const evQueryId = targetEvent || targetSlug || (activeItem?.event_id !== "all" ? activeItem?.event_id : "") || (activeItem?.event_slug !== "all" ? activeItem?.event_slug : "");
    if (evQueryId && evQueryId !== "all") {
      try {
        const [evRows]: any = await pool.query(
          "SELECT id, slug, title, date, venue, city, locations FROM events WHERE id = ? OR slug = ? OR id = ? OR slug = ? LIMIT 1",
          [evQueryId, evQueryId, evQueryId, evQueryId]
        );
        if (evRows && evRows.length > 0) {
          const ev = evRows[0];
          let locs: any[] = [];
          try {
            locs = typeof ev.locations === "string" ? JSON.parse(ev.locations) : (ev.locations || []);
          } catch (_) {}
          const pLoc = Array.isArray(locs) && locs[0] ? locs[0] : null;
          liveEventDate = ev.date || pLoc?.date || "";
          liveEventVenue = ev.venue || pLoc?.venue || "";
          liveEventCity = ev.city || pLoc?.city || "";
        }
      } catch (evErr) {
        console.warn("[/api/promotion-templates/active] Event lookup warn:", evErr);
      }
    }

    const effectiveVenueStr = liveEventVenue && liveEventCity && !liveEventVenue.toLowerCase().includes(liveEventCity.toLowerCase())
      ? `${liveEventVenue}, ${liveEventCity}`
      : (liveEventVenue || liveEventCity || "");

    let parsedHighlights = [];
    try {
      parsedHighlights = typeof activeItem.highlights === "string" ? JSON.parse(activeItem.highlights) : activeItem.highlights;
    } catch (e) {
      parsedHighlights = (activeItem.highlights || "").split(",").map((s: string) => s.trim()).filter(Boolean);
    }
    return res.json({
      success: true,
      template: {
        ...activeItem,
        event_id: activeItem.event_id || targetEvent || "all",
        event_slug: activeItem.event_slug || targetSlug || "all",
        date_text: liveEventDate || activeItem.date_text || "11th December 2026",
        venue_text: effectiveVenueStr || activeItem.venue_text || "Hyderabad",
        event_date: liveEventDate,
        event_venue: effectiveVenueStr,
        event_city: liveEventCity,
        highlights: parsedHighlights || [],
        is_active: true,
      },
    });
  } catch (err: any) {
    console.error("[API] Error fetching active promotion template:", err);
    return res.json({ success: true, template: DEFAULT_PROMOTION_TEMPLATES[0] });
  }
});

// 3. Create or save promotion template
app.post("/api/promotion-templates", authenticateAdmin, async (req, res) => {
  try {
    const data = req.body || {};
    const id = data.id || `tmpl-${Date.now()}`;
    const highlightsStr = Array.isArray(data.highlights) ? JSON.stringify(data.highlights) : (data.highlights || "[]");
    const eventId = data.event_id || "all";
    const eventSlug = data.event_slug || "all";

    if (!pool) {
      return res.json({ success: true, message: "Template saved (memory)", template: { ...data, id } });
    }
    await ensurePromotionTemplatesTable();

    if (data.is_active) {
      if (eventId !== "all") {
        await pool.query("UPDATE promotion_templates SET is_active = 0 WHERE event_id = ?", [eventId]);
      } else {
        await pool.query("UPDATE promotion_templates SET is_active = 0 WHERE event_id = 'all' OR event_id IS NULL");
      }
    }

    await pool.query(
      `INSERT INTO promotion_templates (
        id, event_id, event_slug, title, theme_style, badge_text, top_tagline, event_heading, sub_heading,
        highlights, cta_text, date_text, venue_text, contact_email,
        primary_color, secondary_color, accent_color, footer_bg, qr_destination_url, custom_logo_url, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        event_id = VALUES(event_id),
        event_slug = VALUES(event_slug),
        title = VALUES(title),
        theme_style = VALUES(theme_style),
        badge_text = VALUES(badge_text),
        top_tagline = VALUES(top_tagline),
        event_heading = VALUES(event_heading),
        sub_heading = VALUES(sub_heading),
        highlights = VALUES(highlights),
        cta_text = VALUES(cta_text),
        date_text = VALUES(date_text),
        venue_text = VALUES(venue_text),
        contact_email = VALUES(contact_email),
        primary_color = VALUES(primary_color),
        secondary_color = VALUES(secondary_color),
        accent_color = VALUES(accent_color),
        footer_bg = VALUES(footer_bg),
        qr_destination_url = VALUES(qr_destination_url),
        custom_logo_url = VALUES(custom_logo_url),
        is_active = VALUES(is_active)`,
      [
        id,
        eventId,
        eventSlug,
        data.title || "Custom Promotion Badge",
        data.theme_style || "hr-recall-emerald",
        data.badge_text || "I'M ONE OF THE 2,000+",
        data.top_tagline || "2,000+ HR PROFESSIONALS ONE BIG GATHERING",
        data.event_heading || "AWARDS & CONNECT HR RECALL 2K26",
        data.sub_heading || "Remembering 2026. Calling 2027",
        highlightsStr,
        data.cta_text || "REGISTER NOW",
        data.date_text || "11th December 2026",
        data.venue_text || "Gachibowli, Hyderabad",
        data.contact_email || "registration@executivetalksmedia.in",
        data.primary_color || "#00A86B",
        data.secondary_color || "#0F172A",
        data.accent_color || "#EF4444",
        data.footer_bg || "#064E3B",
        data.qr_destination_url || "/events",
        data.custom_logo_url || "",
        data.is_active ? 1 : 0,
      ]
    );

    io.emit("promotion_template_updated", { id, data });
    return res.json({ success: true, message: "Promotion template saved successfully!", id });
  } catch (err: any) {
    console.error("[API] Error saving promotion template:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to save promotion template" });
  }
});

// 4. Update promotion template
app.put("/api/promotion-templates/:id", authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const data = req.body || {};
    const highlightsStr = Array.isArray(data.highlights) ? JSON.stringify(data.highlights) : (data.highlights || "[]");

    if (!pool) return res.json({ success: true, message: "Updated in memory" });
    await ensurePromotionTemplatesTable();

    if (data.is_active) {
      if (data.event_id && data.event_id !== "all") {
        await pool.query("UPDATE promotion_templates SET is_active = 0 WHERE event_id = ?", [data.event_id]);
      } else {
        await pool.query("UPDATE promotion_templates SET is_active = 0 WHERE event_id = 'all' OR event_id IS NULL");
      }
    }

    await pool.query(
      `UPDATE promotion_templates SET
        event_id = COALESCE(?, event_id),
        event_slug = COALESCE(?, event_slug),
        title = COALESCE(?, title),
        theme_style = COALESCE(?, theme_style),
        badge_text = COALESCE(?, badge_text),
        top_tagline = COALESCE(?, top_tagline),
        event_heading = COALESCE(?, event_heading),
        sub_heading = COALESCE(?, sub_heading),
        highlights = COALESCE(?, highlights),
        cta_text = COALESCE(?, cta_text),
        date_text = COALESCE(?, date_text),
        venue_text = COALESCE(?, venue_text),
        contact_email = COALESCE(?, contact_email),
        primary_color = COALESCE(?, primary_color),
        secondary_color = COALESCE(?, secondary_color),
        accent_color = COALESCE(?, accent_color),
        footer_bg = COALESCE(?, footer_bg),
        qr_destination_url = COALESCE(?, qr_destination_url),
        custom_logo_url = COALESCE(?, custom_logo_url),
        is_active = COALESCE(?, is_active)
      WHERE id = ?`,
      [
        data.event_id,
        data.event_slug,
        data.title,
        data.theme_style,
        data.badge_text,
        data.top_tagline,
        data.event_heading,
        data.sub_heading,
        highlightsStr,
        data.cta_text,
        data.date_text,
        data.venue_text,
        data.contact_email,
        data.primary_color,
        data.secondary_color,
        data.accent_color,
        data.footer_bg,
        data.qr_destination_url,
        data.custom_logo_url,
        typeof data.is_active !== "undefined" ? (data.is_active ? 1 : 0) : null,
        id,
      ]
    );

    io.emit("promotion_template_updated", { id, data });
    return res.json({ success: true, message: "Promotion template updated successfully!" });
  } catch (err: any) {
    console.error("[API] Error updating promotion template:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to update template" });
  }
});

// 5. One-click activate promotion template
app.put("/api/promotion-templates/:id/activate", authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    if (!pool) return res.json({ success: true, message: "Activated" });
    await ensurePromotionTemplatesTable();

    const [rows]: any = await pool.query("SELECT event_id FROM promotion_templates WHERE id = ? LIMIT 1", [id]);
    const eventId = rows && rows[0] ? rows[0].event_id : "all";

    if (eventId && eventId !== "all") {
      await pool.query("UPDATE promotion_templates SET is_active = 0 WHERE event_id = ?", [eventId]);
    } else {
      await pool.query("UPDATE promotion_templates SET is_active = 0 WHERE event_id = 'all' OR event_id IS NULL");
    }
    await pool.query("UPDATE promotion_templates SET is_active = 1 WHERE id = ?", [id]);

    io.emit("promotion_template_activated", { id, eventId });
    return res.json({ success: true, message: "Active promotion template updated!" });
  } catch (err: any) {
    console.error("[API] Error activating promotion template:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to activate template" });
  }
});

// 6. Delete promotion template
app.delete("/api/promotion-templates/:id", authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    if (!pool) return res.json({ success: true, message: "Deleted" });
    await pool.query("DELETE FROM promotion_templates WHERE id = ?", [id]);
    return res.json({ success: true, message: "Promotion template removed." });
  } catch (err: any) {
    console.error("[API] Error deleting promotion template:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to delete template" });
  }
});

// 7. Update attendee photo for badge / poster
app.post("/api/registrations/:id/photo", async (req, res) => {
  try {
    const { id } = req.params;
    const { photo_url } = req.body;
    if (!photo_url) return res.status(400).json({ success: false, message: "Photo URL is required" });
    const isImageData = typeof photo_url === "string" && /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(photo_url);
    const isSafeUrl = typeof photo_url === "string" && /^(https:\/\/|\/api\/media\/|\/uploads\/)/i.test(photo_url);
    if ((!isImageData && !isSafeUrl) || photo_url.length > 12 * 1024 * 1024) {
      return res.status(400).json({ success: false, message: "Please upload a valid photo (PNG, JPG or WEBP)." });
    }
    if (!(await getRegistrationById(id))) {
      return res.status(404).json({ success: false, message: "Registration not found." });
    }

    if (pool) {
      try {
        await pool.query("ALTER TABLE registrations ADD COLUMN photo_url LONGTEXT;");
      } catch (e) {}
      await pool.query("UPDATE registrations SET photo_url = ? WHERE id = ?", [photo_url, id]);
    }

    return res.json({ success: true, message: "Attendee photo saved successfully!", photo_url });
  } catch (err: any) {
    console.error("[API] Error saving attendee photo:", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to save photo" });
  }
});

// SPA Wildcard Route Fallback
app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api")) {
    return next();
  }

  // Prevent returning index.html for missing images/static assets so onError works
  const ext = path.extname(req.path).toLowerCase();
  if (
    [".jpg", ".jpeg", ".png", ".gif", ".webp", ".svg", ".ico", ".css", ".js", ".woff", ".woff2", ".ttf"].includes(ext) ||
    req.path.startsWith("/uploads/") ||
    req.path.startsWith("/assets/")
  ) {
    return res.status(404).send("File not found");
  }

  if (activeFrontendDist) {
    const indexPath = path.join(activeFrontendDist, "index.html");
    if (fs.existsSync(indexPath)) {
      return res.sendFile(indexPath);
    }
  }
  return res.send("Executive Talks Media Business Intelligence Backend Server Running!");
});

// Initialize DB and start HTTP server
initDatabase().then(() => {
  server.listen(PORT, () => {
    console.log(`=======================================================`);
    console.log(`🚀 Executive Talks Media Business Intelligence Realtime Server Running!`);
    console.log(`📡 HTTP API: http://localhost:${PORT}/api/health`);
    console.log(`⚡ WebSocket Server (Socket.IO): ws://localhost:${PORT}`);
    console.log(`🔑 Admin Login API: http://localhost:${PORT}/api/admin/login`);
    console.log(`=======================================================`);
  });
});
