import React, { useRef, useState, useEffect } from "react";
import {
  Download,
  Share2,
  Upload,
  Calendar,
  MapPin,
  Check,
  Sparkles,
  ExternalLink,
  MessageCircle,
  Linkedin,
  Facebook,
  Instagram,
  RefreshCw,
  Camera,
  QrCode,
  ShieldCheck,
  Award,
  BadgeCheck,
} from "lucide-react";
import QRCode from "qrcode";
import { toast } from "sonner";
import executivetalksLogo from "@/assets/executivetalks-logo.jpeg";
import HR_RECALL_LANYARD_POSTER from "@/assets/hr-recall-2k26-lanyard.jpg";
import LANYARD_POSTER_BLANK from "@/assets/lanyard-poster-blank.jpg";

export interface PromotionTemplate {
  id: string;
  event_id?: string;
  event_slug?: string;
  title: string;
  theme_style?: string; // "hr-recall-emerald" | "spotlight-center" | "editorial-split" | "prestige-gold-framed" | "cyber-tech-conclave"
  badge_text?: string;
  top_tagline?: string;
  event_heading?: string;
  sub_heading?: string;
  highlights?: string[] | string;
  cta_text?: string;
  date_text?: string;
  venue_text?: string;
  contact_email?: string;
  primary_color?: string;
  secondary_color?: string;
  accent_color?: string;
  footer_bg?: string;
  qr_destination_url?: string;
  custom_logo_url?: string;
  is_active?: boolean | number;
}

export interface AttendeeBadgeData {
  id?: string;
  name: string;
  designation?: string;
  organization?: string;
  photo_url?: string;
  event_title?: string;
  event_slug?: string;
  event_id?: string;
  date?: string;
  venue?: string;
  city?: string;
  regId?: string;
}

interface PromotionBadgeCardProps {
  template: PromotionTemplate;
  attendee: AttendeeBadgeData;
  onPhotoChange?: (photoUrl: string) => void;
  allowPhotoUpload?: boolean;
  className?: string;
  hideActionButtons?: boolean;
}

export default function PromotionBadgeCard({
  template,
  attendee,
  onPhotoChange,
  allowPhotoUpload = true,
  className = "",
  hideActionButtons = false,
}: PromotionBadgeCardProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string>("");
  const [exporting, setExporting] = useState<boolean>(false);
  const [localPhoto, setLocalPhoto] = useState<string>(attendee.photo_url || "");
  const [renderedPosterUri, setRenderedPosterUri] = useState<string>("");
  const [liveEventDetails, setLiveEventDetails] = useState<any>(null);
  // Full-screen poster view for phones, where "long-press → Save image" is the reliable way to save
  const [saveOverlayUri, setSaveOverlayUri] = useState<string>("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (attendee.photo_url) {
      setLocalPhoto(attendee.photo_url);
    }
  }, [attendee.photo_url]);

  // Dynamic Event Slug: Prioritize the specific event the attendee is registered for
  const rawEventSlug =
    (attendee.event_slug || "").trim() ||
    (template.event_slug || "").trim() ||
    (attendee.event_title
      ? attendee.event_title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
      : "") ||
    (template.event_heading
      ? template.event_heading.toLowerCase().replace(/^awards\s*&\s*connect\s*/i, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
      : "") ||
    "hr-recall-2k26";

  // Clean the slug to prevent double 'events/' or slashes
  const cleanEventSlug = rawEventSlug
    .replace(/^https?:\/\/[^/]+/i, "")
    .replace(/^\/+|\/+$/g, "")
    .replace(/^events\//i, "");


  // Auto-fetch the actual event date & venue from API if not fully provided or when defaults are present
  useEffect(() => {
    let isCurrent = true;
    const targetSlugOrId =
      (attendee.event_slug || "").trim() ||
      (template.event_slug && template.event_slug !== "all" ? template.event_slug : "") ||
      (attendee.event_id && attendee.event_id !== "all" ? attendee.event_id : "") ||
      (template.event_id && template.event_id !== "all" ? template.event_id : "") ||
      (cleanEventSlug && cleanEventSlug !== "all" ? cleanEventSlug : "");

    if (targetSlugOrId) {
      fetch(`/api/events/${encodeURIComponent(targetSlugOrId)}`)
        .then((res) => res.json())
        .then((json) => {
          if (!isCurrent) return;
          const ev = json?.event || (json?.id ? json : null);
          if (ev) {
            setLiveEventDetails(ev);
          }
        })
        .catch(() => {});
    }
    return () => {
      isCurrent = false;
    };
  }, [attendee.event_slug, template.event_slug, attendee.event_id, template.event_id, cleanEventSlug]);

  // Parse highlights
  const highlightsKey = typeof template.highlights === "string" ? template.highlights : JSON.stringify(template.highlights || null);
  const highlights: string[] = Array.isArray(template.highlights)
    ? template.highlights
    : typeof template.highlights === "string"
    ? template.highlights.startsWith("[")
      ? JSON.parse(template.highlights || "[]")
      : template.highlights.split(",").map((s) => s.trim()).filter(Boolean)
    : [
        "2000+ HR Pros",
        "50+ Speakers",
        "Awards",
        "Networking",
      ];

  // Helper to format ISO/YYYY-MM-DD or raw date strings into clean "DD MMMM YYYY"
  const formatBadgeDate = (rawDate?: string): string => {
    if (!rawDate || typeof rawDate !== "string") return "";
    let clean = rawDate.replace(/^📅\s*/i, "").replace(/^Date:\s*/i, "").trim();
    if (!clean) return "";

    // Check if YYYY-MM-DD or YYYY/MM/DD
    const ymdMatch = clean.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})$/);
    if (ymdMatch) {
      const year = parseInt(ymdMatch[1]!, 10);
      const month = parseInt(ymdMatch[2]!, 10) - 1;
      const day = parseInt(ymdMatch[3]!, 10);
      const d = new Date(year, month, day);
      if (!isNaN(d.getTime())) {
        const monthNames = [
          "January", "February", "March", "April", "May", "June",
          "July", "August", "September", "October", "November", "December"
        ];
        return `${day} ${monthNames[month]} ${year}`;
      }
    }
    return clean;
  };

  // Helper to format venue cleanly without duplicate icons or city duplication
  const formatBadgeVenue = (rawVenue?: string, rawCity?: string): string => {
    let clean = (rawVenue || "").replace(/^📍\s*:?\s*/i, "").replace(/^Venue:\s*/i, "").trim();
    const cleanCity = (rawCity || "").replace(/^📍\s*:?\s*/i, "").trim();
    if (clean && cleanCity && !clean.toLowerCase().includes(cleanCity.toLowerCase())) {
      clean = `${clean}, ${cleanCity}`;
    } else if (!clean && cleanCity) {
      clean = cleanCity;
    }
    return clean || "Hyderabad";
  };

  let liveLocs: any[] = [];
  try {
    liveLocs = typeof liveEventDetails?.locations === "string" ? JSON.parse(liveEventDetails.locations) : (liveEventDetails?.locations || []);
  } catch (_) {}
  const primaryLiveLoc = Array.isArray(liveLocs) && liveLocs[0] ? liveLocs[0] : null;

  // Dynamic values
  const themeStyle = template.theme_style || "hr-recall-emerald";
  const isPortraitPoster = themeStyle === "vip-lanyard-poster";
  // Event photo used as the blurred hall background of the portrait poster
  const posterBackgroundUrl: string = liveEventDetails?.image || liveEventDetails?.about_image || "";
  const topTagline = template.top_tagline || "2,000+ HR PROFESSIONALS ONE BIG GATHERING";
  const badgeText = template.badge_text || "I'M ONE OF THE 2,000+";
  const eventHeading = template.event_heading || "AWARDS & CONNECT HR RECALL 2K26";
  const subHeading = template.sub_heading || "Remembering 2026. Calling 2027";

  // Lanyard poster (Design 9): a global template carries HR Recall's heading, so for other events the
  // card shows that event's own title. An event-specific template keeps its own heading.
  const templateIsForThisEvent =
    (!!template.event_id && template.event_id !== "all") || (!!template.event_slug && template.event_slug !== "all");
  const actualEventTitle = String(liveEventDetails?.title || attendee.event_title || "").trim();
  const actualEventRefs = [liveEventDetails?.slug, liveEventDetails?.title, attendee.event_slug, attendee.event_id, attendee.event_title]
    .map((v) => String(v || "").trim())
    .filter((v) => v && v !== "all");
  const isHrRecallEvent = (actualEventRefs.length ? actualEventRefs : [eventHeading, cleanEventSlug]).some((v) =>
    /hr[\s_-]*recall/i.test(v)
  );
  const lanyardHeading = (templateIsForThisEvent && template.event_heading) || actualEventTitle || eventHeading;
  const lanyardSubHeading = templateIsForThisEvent ? template.sub_heading || "" : actualEventTitle ? "" : subHeading;
  const ctaText = template.cta_text || "REGISTER NOW";

  // Prioritize attendee's specific event date/venue, then fetched live event details, then template, then defaults
  const rawCandidateDate =
    (attendee.date && attendee.date !== "11th December 2026" && attendee.date !== "24 October 2026" ? attendee.date : "") ||
    liveEventDetails?.date ||
    primaryLiveLoc?.date ||
    template.date_text ||
    attendee.date ||
    "11th December 2026";

  const dateText = formatBadgeDate(rawCandidateDate);

  const rawCandidateVenue =
    (attendee.venue && attendee.venue !== "Gachibowli, Hyderabad" && attendee.venue !== "Manjeera Trinity Convention, KPHB" ? attendee.venue : "") ||
    liveEventDetails?.venue ||
    primaryLiveLoc?.venue ||
    template.venue_text ||
    attendee.venue ||
    "";

  const rawCandidateCity = attendee.city || liveEventDetails?.city || primaryLiveLoc?.city || "";
  const venueText = formatBadgeVenue(rawCandidateVenue, rawCandidateCity);

  const contactEmail = template.contact_email || "registration@executivetalksmedia.in";

  const primaryColor = template.primary_color || "#00A86B";
  const secondaryColor = template.secondary_color || "#0F172A";
  const accentColor = template.accent_color || "#EF4444";
  const footerBg = template.footer_bg || "#064E3B";

  const attendeeName = (attendee.name || "VICTOR KOMAVARAPU").toUpperCase();
  const attendeeDesignation = attendee.designation || "Unit Head – HR(Manager)";
  const attendeeCompany = (attendee.organization || "CARE HOSPITALS").toUpperCase();

  // Dynamic Live Domain Origin (Always ensures full https:// protocol so mobile cameras instantly launch the browser)
  const liveOrigin = (() => {
    if (typeof window !== "undefined" && window.location.origin) {
      const o = window.location.origin.trim().replace(/\/+$/, "");
      if (!o.includes("localhost") && !o.includes("127.0.0.1")) {
        return o;
      }
    }
    return "https://executivetalksmedia.in";
  })();

  // Exact Dynamic Live Event URL (e.g. "https://executivetalksmedia.in/events/hr-recall-2k26-2903")
  const dynamicEventPageUrl = `${liveOrigin}/events/${cleanEventSlug}`;

  // QR Target URL: Always guarantee a full, direct HTTPS URL linking directly to the specific event
  const qrTarget = (() => {
    // If attendee belongs to a specific event, prioritize linking directly to that event:
    if (attendee.event_slug && attendee.event_slug.trim()) {
      return dynamicEventPageUrl;
    }
    const tplQr = (template.qr_destination_url || "").trim();
    if (tplQr) {
      if (/^https?:\/\//i.test(tplQr)) {
        return tplQr;
      }
      return `${liveOrigin}${tplQr.startsWith("/") ? "" : "/"}${tplQr}`;
    }
    return dynamicEventPageUrl;
  })();

  // Generate QR Code
  useEffect(() => {
    QRCode.toDataURL(qrTarget, {
      errorCorrectionLevel: "H",
      margin: 1,
      width: 300,
      color: {
        dark: "#0f172a",
        light: "#ffffff",
      },
    })
      .then((url) => setQrDataUrl(url))
      .catch((err) => console.error("QR Code generation error:", err));
  }, [qrTarget]);

  // Handle Photo File Upload
  const handlePhotoSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 5 * 1024 * 1024) {
      toast.error("Please select an image smaller than 5MB");
      return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
      const dataUrl = event.target?.result as string;
      if (dataUrl) {
        setLocalPhoto(dataUrl);
        if (onPhotoChange) {
          onPhotoChange(dataUrl);
        }
        toast.success("Photo updated on badge!");
      }
    };
    reader.onerror = () => {
      toast.error("Failed to read image file");
    };
    reader.readAsDataURL(file);
  };

  // Helper to load image for canvas safely without CORS taint or rejection issues
  const loadImage = (src: string): Promise<HTMLImageElement | null> => {
    if (!src) return Promise.resolve(null);
    return new Promise((resolve) => {
      // 1. Data URLs and Blob URLs can be loaded directly with zero CORS issues
      if (src.startsWith("data:") || src.startsWith("blob:")) {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = src;
        return;
      }

      // 2. Fetch as Blob for network and relative URLs to ensure untainted canvas export
      fetch(src, { mode: "cors" })
        .then((res) => {
          if (!res.ok) throw new Error("Fetch failed");
          return res.blob();
        })
        .then((blob) => {
          const blobUrl = URL.createObjectURL(blob);
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = () => resolve(null);
          img.src = blobUrl;
        })
        .catch(() => {
          // Fallback to standard Image with crossOrigin anonymous
          const img = new Image();
          img.crossOrigin = "anonymous";
          img.onload = () => resolve(img);
          // No further fallback: an image loaded without CORS "taints" the canvas, and then the
          // poster can neither be previewed nor downloaded. Better to draw it without that image.
          img.onerror = () => resolve(null);
          img.src = src;
        });
    });
  };

  // Background photo loader that never taints the canvas: if the image cannot be read
  // (e.g. another site without CORS) it is skipped, so download / share keeps working.
  const loadImageNoTaint = (src: string): Promise<HTMLImageElement | null> => {
    if (!src) return Promise.resolve(null);
    if (src.startsWith("data:") || src.startsWith("blob:")) return loadImage(src);
    return fetch(src, { mode: "cors" })
      .then((res) => (res.ok ? res.blob() : Promise.reject(new Error("fetch failed"))))
      .then(
        (blob) =>
          new Promise<HTMLImageElement | null>((resolve) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => resolve(null);
            img.src = URL.createObjectURL(blob);
          })
      )
      .catch(() => null);
  };

  // =========================================================================
  // HIGH-RESOLUTION 1080x1080px (Universal Square Social Media) CANVAS EXPORTER
  // =========================================================================
  const generatePosterBlob = async (): Promise<{ blob: Blob; file: File; dataUri: string } | null> => {
    try {
      setExporting(true);
      const canvas = document.createElement("canvas");
      const W = 1080;
      // Portrait poster (A4 ratio) for the lanyard poster layout, square for the rest
      const H = isPortraitPoster ? 1528 : 1080;
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Could not initialize 2D canvas");

      // Load logo, QR and user photo safely
      const [logoImg, qrImg, photoImg, bgImg, lanyardArtImg] = await Promise.all([
        loadImage(template.custom_logo_url || executivetalksLogo),
        qrDataUrl ? loadImage(qrDataUrl) : Promise.resolve(null),
        localPhoto ? loadImage(localPhoto) : Promise.resolve(null),
        isPortraitPoster && posterBackgroundUrl ? loadImageNoTaint(posterBackgroundUrl) : Promise.resolve(null),
        isPortraitPoster ? loadImageNoTaint(isHrRecallEvent ? HR_RECALL_LANYARD_POSTER : LANYARD_POSTER_BLANK) : Promise.resolve(null),
      ]);

      // -----------------------------------------------------------
      // TEMPLATE 1: "hr-recall-emerald" (The Exact Image 2 Reference Layout)
      // -----------------------------------------------------------
      if (themeStyle === "hr-recall-emerald") {
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, W, H);

        // Top right diagonal polygon (emerald + dark navy)
        ctx.fillStyle = primaryColor;
        ctx.beginPath();
        ctx.moveTo(W * 0.45, 0);
        ctx.lineTo(W, 0);
        ctx.lineTo(W, H * 0.82);
        ctx.lineTo(W * 0.62, H * 0.44);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = secondaryColor;
        ctx.beginPath();
        ctx.moveTo(W * 0.62, 0);
        ctx.lineTo(W, 0);
        ctx.lineTo(W, H * 0.44);
        ctx.closePath();
        ctx.fill();

        // Bottom right emerald triangle accent
        ctx.fillStyle = primaryColor;
        ctx.beginPath();
        ctx.moveTo(W * 0.68, H * 0.88);
        ctx.lineTo(W * 0.88, H * 0.74);
        ctx.lineTo(W * 0.88, H * 0.88);
        ctx.closePath();
        ctx.fill();

        // Logo
        if (logoImg) {
          ctx.drawImage(logoImg, 50, 40, 240, 78);
        } else {
          ctx.fillStyle = "#0F172A";
          ctx.font = "bold 32px sans-serif";
          ctx.fillText("Executive Talks", 50, 85);
        }

        // Top Tagline
        ctx.fillStyle = "#0F172A";
        ctx.font = "bold 30px sans-serif";
        ctx.textAlign = "left";
        ctx.fillText("2,000+ HR PROFESSIONALS", 50, 165);

        ctx.fillStyle = "#1E1B4B";
        ctx.font = "900 40px sans-serif";
        ctx.fillText("ONE BIG GATHERING", 50, 212);

        // Event Brand Box
        ctx.fillStyle = "#0F172A";
        ctx.font = "800 16px sans-serif";
        ctx.fillText("AWARDS & CONNECT", 50, 275);

        ctx.fillStyle = "#0284C7";
        ctx.font = "900 42px sans-serif";
        ctx.fillText(eventHeading, 50, 325);

        ctx.fillStyle = "#1E293B";
        ctx.font = "bold 20px sans-serif";
        ctx.fillText(subHeading, 50, 365);

        // Name, Designation, Company
        const ny = 445;
        ctx.fillStyle = "#0F172A";
        ctx.font = "900 42px sans-serif";
        ctx.fillText(attendeeName, 50, ny);

        ctx.fillStyle = accentColor || "#E11D48";
        ctx.font = "bold 26px sans-serif";
        ctx.fillText(attendeeDesignation, 50, ny + 42);

        ctx.fillStyle = "#1E1B4B";
        ctx.font = "900 28px sans-serif";
        ctx.fillText(attendeeCompany, 50, ny + 82);

        // Bottom Left Action Block: REGISTER NOW + Bullets on left, QR on right!
        const actY = ny + 125;
        // REGISTER NOW button
        ctx.fillStyle = primaryColor;
        ctx.beginPath();
        ctx.roundRect(50, actY, 205, 48, 24);
        ctx.fill();

        ctx.fillStyle = "#FFFFFF";
        ctx.font = "900 18px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(ctaText, 152, actY + 31);

        // Bullets below button
        ctx.fillStyle = "#0F172A";
        ctx.font = "900 21px sans-serif";
        ctx.textAlign = "left";
        let by = actY + 85;
        highlights.slice(0, 4).forEach((h) => {
          ctx.fillText(`• ${h}`, 50, by);
          by += 38;
        });

        // QR Scanner (Sitting right beside bullets!)
        if (qrImg) {
          const qrSize = 175;
          const qrX = 285;
          const qrY = actY + 5;
          ctx.drawImage(qrImg, qrX, qrY, qrSize, qrSize);
        }

        // Right side: HUGE Circular Photo (Right-centered!)
        const cx = W * 0.73;
        const cy = 490;
        const cr = 230; // 460px diameter!

        // Dark outer ring
        ctx.beginPath();
        ctx.arc(cx, cy, cr + 10, 0, Math.PI * 2);
        ctx.fillStyle = secondaryColor;
        ctx.fill();

        // White inner ring
        ctx.beginPath();
        ctx.arc(cx, cy, cr + 4, 0, Math.PI * 2);
        ctx.fillStyle = "#FFFFFF";
        ctx.fill();

        // Photo draw
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, cr, 0, Math.PI * 2);
        ctx.clip();
        if (photoImg) {
          const asp = photoImg.width / photoImg.height;
          let dw = cr * 2;
          let dh = cr * 2;
          let dx = cx - cr;
          let dy = cy - cr;
          if (asp > 1) {
            dw = cr * 2 * asp;
            dx = cx - dw / 2;
          } else {
            dh = (cr * 2) / asp;
            dy = cy - dh / 2;
          }
          ctx.drawImage(photoImg, dx, dy, dw, dh);
        } else {
          ctx.fillStyle = "#0F172A";
          ctx.fillRect(cx - cr, cy - cr, cr * 2, cr * 2);
          ctx.fillStyle = "#FFFFFF";
          ctx.font = "bold 90px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(attendeeName.charAt(0) || "E", cx, cy + 30);
        }
        ctx.restore();

        // Badge Pill attached to top-left curve of circle
        const px = cx - 210;
        const py = cy - cr + 12;
        ctx.fillStyle = "#FFFFFF";
        ctx.shadowColor = "rgba(0,0,0,0.25)";
        ctx.shadowBlur = 12;
        ctx.beginPath();
        ctx.roundRect(px, py, 260, 46, 23);
        ctx.fill();
        ctx.shadowColor = "transparent";

        ctx.strokeStyle = "#CBD5E1";
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.fillStyle = "#0F172A";
        ctx.font = "900 18px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(badgeText, px + 130, py + 29);

        // Bottom Footer (Generous 160px height, flush to bottom, NEVER cropped)
        const fH = 160;
        const fy = H - fH;
        ctx.fillStyle = footerBg;
        ctx.fillRect(0, fy, W, fH);

        ctx.fillStyle = "#E2E8F0";
        ctx.font = "600 23px sans-serif";
        ctx.textAlign = "left";
        ctx.fillText(`For queries & registration: ${contactEmail}`, 50, fy + 58);

        ctx.fillStyle = "#FFFFFF";
        ctx.font = "bold 25px sans-serif";
        ctx.fillText(`📅 Date: ${dateText}          📍: ${venueText}`, 50, fy + 112);
      }

      // -----------------------------------------------------------
      // TEMPLATE 2: "spotlight-center" (Grand Centered Spotlight)
      // -----------------------------------------------------------
      else if (themeStyle === "spotlight-center") {
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, W, H);

        // Top arc header
        ctx.fillStyle = secondaryColor;
        ctx.fillRect(0, 0, W, 220);

        // Gold/primary trim line
        ctx.fillStyle = primaryColor;
        ctx.fillRect(0, 216, W, 8);

        // Logo centered at top
        if (logoImg) {
          ctx.drawImage(logoImg, W / 2 - 110, 25, 220, 70);
        }

        ctx.fillStyle = "#FFFFFF";
        ctx.font = "900 28px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(topTagline, W / 2, 145);

        ctx.fillStyle = primaryColor;
        ctx.font = "bold 20px sans-serif";
        ctx.fillText(eventHeading, W / 2, 185);

        // Centered Hero Photo with Glowing Gold Halo
        const cx = W / 2;
        const cy = 410;
        const cr = 150;

        ctx.beginPath();
        ctx.arc(cx, cy, cr + 12, 0, Math.PI * 2);
        ctx.fillStyle = primaryColor;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(cx, cy, cr + 6, 0, Math.PI * 2);
        ctx.fillStyle = "#FFFFFF";
        ctx.fill();

        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, cr, 0, Math.PI * 2);
        ctx.clip();
        if (photoImg) {
          ctx.drawImage(photoImg, cx - cr, cy - cr, cr * 2, cr * 2);
        } else {
          ctx.fillStyle = "#0F172A";
          ctx.fillRect(cx - cr, cy - cr, cr * 2, cr * 2);
          ctx.fillStyle = "#FFFFFF";
          ctx.font = "bold 90px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(attendeeName.charAt(0) || "E", cx, cy + 30);
        }
        ctx.restore();

        // Floating Pill below photo
        ctx.fillStyle = secondaryColor;
        ctx.beginPath();
        ctx.roundRect(W / 2 - 140, cy + cr - 15, 280, 44, 22);
        ctx.fill();
        ctx.fillStyle = "#FFFFFF";
        ctx.font = "900 18px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(badgeText, W / 2, cy + cr + 14);

        // Centered Name, Desig, Company
        ctx.fillStyle = "#0F172A";
        ctx.font = "900 44px sans-serif";
        ctx.fillText(attendeeName, W / 2, 635);

        ctx.fillStyle = accentColor;
        ctx.font = "bold 26px sans-serif";
        ctx.fillText(attendeeDesignation, W / 2, 675);

        ctx.fillStyle = "#475569";
        ctx.font = "900 28px sans-serif";
        ctx.fillText(attendeeCompany, W / 2, 715);

        // Bottom Split Boxes: Fits within canvas, never overlaps footer
        // Left Box: Highlights
        ctx.fillStyle = "#F8FAFC";
        ctx.beginPath();
        ctx.roundRect(60, 735, 465, 175, 18);
        ctx.fill();
        ctx.strokeStyle = "#E2E8F0";
        ctx.stroke();

        ctx.fillStyle = "#0F172A";
        ctx.font = "900 20px sans-serif";
        ctx.textAlign = "left";
        ctx.fillText("SUMMIT HIGHLIGHTS", 85, 775);
        let sy = 810;
        highlights.slice(0, 3).forEach((h) => {
          ctx.font = "bold 17px sans-serif";
          ctx.fillStyle = "#334155";
          ctx.fillText(`✓  ${h}`, 85, sy);
          sy += 30;
        });

        // Right Box: QR Code & CTA
        ctx.fillStyle = "#F8FAFC";
        ctx.beginPath();
        ctx.roundRect(555, 735, 465, 175, 18);
        ctx.fill();
        ctx.strokeStyle = "#E2E8F0";
        ctx.stroke();

        if (qrImg) {
          ctx.drawImage(qrImg, 575, 750, 145, 145);
        }

        ctx.fillStyle = primaryColor;
        ctx.beginPath();
        ctx.roundRect(735, 775, 265, 46, 23);
        ctx.fill();
        ctx.fillStyle = "#FFFFFF";
        ctx.font = "900 18px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(ctaText, 868, 805);

        ctx.fillStyle = "#475569";
        ctx.font = "bold 14px sans-serif";
        ctx.fillText("Scan to register / check in", 868, 850);

        // Footer Strip (Flush to bottom, never cropped)
        const fH = 150;
        const fy = H - fH;
        ctx.fillStyle = footerBg;
        ctx.fillRect(0, fy, W, fH);
        ctx.fillStyle = "#FFFFFF";
        ctx.font = "bold 23px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(`📅 ${dateText}   |   📍 ${venueText}   |   ✉️ ${contactEmail}`, W / 2, fy + 85);
      }

      // -----------------------------------------------------------
      // TEMPLATE 3: "editorial-split" (Forbes/Magazine Keynote Column)
      // -----------------------------------------------------------
      else if (themeStyle === "editorial-split") {
        ctx.fillStyle = "#0F172A";
        ctx.fillRect(0, 0, W, H);

        // Left Column (Photo Card)
        ctx.fillStyle = "#1E293B";
        ctx.beginPath();
        ctx.roundRect(50, 50, 440, H - 100, 24);
        ctx.fill();

        ctx.save();
        ctx.beginPath();
        ctx.roundRect(50, 50, 440, H - 100, 24);
        ctx.clip();
        if (photoImg) {
          ctx.drawImage(photoImg, 50, 50, 440, H - 100);
        } else {
          ctx.fillStyle = "#0B0F19";
          ctx.fillRect(50, 50, 440, H - 100);
          ctx.fillStyle = "#FFFFFF";
          ctx.font = "bold 100px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(attendeeName.charAt(0) || "E", 270, H / 2);
        }

        // Overlay gradient at bottom of photo
        const grad = ctx.createLinearGradient(0, H - 350, 0, H - 50);
        grad.addColorStop(0, "transparent");
        grad.addColorStop(1, "rgba(15,23,42,0.95)");
        ctx.fillStyle = grad;
        ctx.fillRect(50, H - 350, 440, 300);

        // Pill on photo
        ctx.fillStyle = primaryColor;
        ctx.beginPath();
        ctx.roundRect(80, H - 140, 380, 50, 25);
        ctx.fill();
        ctx.fillStyle = "#FFFFFF";
        ctx.font = "900 20px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(badgeText, 270, H - 108);

        ctx.restore();

        // Right Column (White Card Details)
        ctx.fillStyle = "#FFFFFF";
        ctx.beginPath();
        ctx.roundRect(510, 50, 520, H - 100, 24);
        ctx.fill();

        // Right content
        if (logoImg) {
          ctx.drawImage(logoImg, 550, 90, 200, 65);
        }

        ctx.fillStyle = primaryColor;
        ctx.font = "900 16px sans-serif";
        ctx.textAlign = "left";
        ctx.fillText("OFFICIAL DELEGATE CREDENTIAL", 550, 200);

        ctx.fillStyle = "#0F172A";
        ctx.font = "900 36px sans-serif";
        ctx.fillText(topTagline, 550, 245);

        ctx.fillStyle = "#0284C7";
        ctx.font = "900 32px sans-serif";
        ctx.fillText(eventHeading, 550, 320);

        ctx.fillStyle = "#64748B";
        ctx.font = "bold 18px sans-serif";
        ctx.fillText(subHeading, 550, 360);

        // Attendee Name
        ctx.fillStyle = "#0F172A";
        ctx.font = "900 40px sans-serif";
        ctx.fillText(attendeeName, 550, 450);

        ctx.fillStyle = accentColor;
        ctx.font = "bold 24px sans-serif";
        ctx.fillText(attendeeDesignation, 550, 490);

        ctx.fillStyle = "#0F172A";
        ctx.font = "900 26px sans-serif";
        ctx.fillText(attendeeCompany, 550, 530);

        // QR Code & Highlights Box
        ctx.fillStyle = "#F1F5F9";
        ctx.beginPath();
        ctx.roundRect(550, 580, 440, 260, 16);
        ctx.fill();

        if (qrImg) {
          ctx.drawImage(qrImg, 570, 610, 190, 190);
        }

        ctx.fillStyle = "#0F172A";
        ctx.font = "bold 18px sans-serif";
        ctx.fillText(ctaText, 780, 635);

        let ey = 675;
        highlights.forEach((h) => {
          ctx.font = "600 16px sans-serif";
          ctx.fillStyle = "#334155";
          ctx.fillText(`• ${h}`, 780, ey);
          ey += 32;
        });

        // Bottom right footer inside card
        ctx.fillStyle = footerBg;
        ctx.beginPath();
        ctx.roundRect(550, 870, 440, 120, 16);
        ctx.fill();

        ctx.fillStyle = "#FFFFFF";
        ctx.font = "bold 18px sans-serif";
        ctx.fillText(`📅 ${dateText}`, 575, 915);
        ctx.fillText(`📍 ${venueText}`, 575, 950);
        ctx.font = "600 15px sans-serif";
        ctx.fillStyle = "#CBD5E1";
        ctx.fillText(`✉️ ${contactEmail}`, 575, 980);
      }

      // -----------------------------------------------------------
      // TEMPLATE 4: "prestige-gold-framed" (Luxury Gold Obsidian)
      // -----------------------------------------------------------
      else if (themeStyle === "prestige-gold-framed") {
        ctx.fillStyle = "#090D16";
        ctx.fillRect(0, 0, W, H);

        // Double Gold Border
        ctx.strokeStyle = primaryColor;
        ctx.lineWidth = 4;
        ctx.strokeRect(30, 30, W - 60, H - 60);

        ctx.strokeStyle = "rgba(212,175,55,0.4)";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(42, 42, W - 84, H - 84);

        // Header Crest
        if (logoImg) {
          ctx.drawImage(logoImg, W / 2 - 110, 65, 220, 70);
        }

        ctx.fillStyle = primaryColor;
        ctx.font = "900 24px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(topTagline, W / 2, 175);

        ctx.fillStyle = "#FFFFFF";
        ctx.font = "900 36px sans-serif";
        ctx.fillText(eventHeading, W / 2, 225);

        // Left photo card + Right Details
        const px = 100;
        const py = 290;
        const pw = 340;
        const ph = 400;

        ctx.strokeStyle = primaryColor;
        ctx.lineWidth = 3;
        ctx.strokeRect(px, py, pw, ph);

        ctx.save();
        ctx.beginPath();
        ctx.rect(px + 4, py + 4, pw - 8, ph - 8);
        ctx.clip();
        if (photoImg) {
          ctx.drawImage(photoImg, px + 4, py + 4, pw - 8, ph - 8);
        } else {
          ctx.fillStyle = "#1E293B";
          ctx.fillRect(px, py, pw, ph);
          ctx.fillStyle = "#FFFFFF";
          ctx.font = "bold 80px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(attendeeName.charAt(0) || "E", px + pw / 2, py + ph / 2);
        }
        ctx.restore();

        // VIP Pill over Photo
        ctx.fillStyle = primaryColor;
        ctx.beginPath();
        ctx.roundRect(px + 30, py + ph - 25, pw - 60, 46, 23);
        ctx.fill();
        ctx.fillStyle = "#000000";
        ctx.font = "900 18px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(badgeText, px + pw / 2, py + ph + 5);

        // Right details
        ctx.textAlign = "left";
        ctx.fillStyle = "#FFFFFF";
        ctx.font = "900 42px sans-serif";
        ctx.fillText(attendeeName, 490, 350);

        ctx.fillStyle = accentColor;
        ctx.font = "bold 26px sans-serif";
        ctx.fillText(attendeeDesignation, 490, 395);

        ctx.fillStyle = "#94A3B8";
        ctx.font = "900 28px sans-serif";
        ctx.fillText(attendeeCompany, 490, 440);

        // Highlights
        let hy = 500;
        highlights.forEach((h) => {
          ctx.fillStyle = primaryColor;
          ctx.font = "bold 20px sans-serif";
          ctx.fillText("✦", 490, hy);
          ctx.fillStyle = "#E2E8F0";
          ctx.fillText(h, 520, hy);
          hy += 38;
        });

        // Bottom QR Section
        if (qrImg) {
          ctx.drawImage(qrImg, 100, 750, 180, 180);
        }

        ctx.fillStyle = primaryColor;
        ctx.beginPath();
        ctx.roundRect(320, 780, 260, 50, 25);
        ctx.fill();
        ctx.fillStyle = "#000000";
        ctx.font = "900 20px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(ctaText, 450, 812);

        // Bottom Gold Footer
        ctx.fillStyle = footerBg;
        ctx.fillRect(42, H - 140, W - 84, 80);
        ctx.fillStyle = "#FFFFFF";
        ctx.font = "bold 20px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(`📅 ${dateText}   •   📍 ${venueText}   •   ✉️ ${contactEmail}`, W / 2, H - 95);
      }

      // -----------------------------------------------------------
      // TEMPLATE: "hr-recall-purple" (The Exact 1st Image Model)
      // -----------------------------------------------------------
      else if (themeStyle === "hr-recall-purple") {
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, W, H);

        // Top Right Logo
        if (logoImg) {
          ctx.drawImage(logoImg, W - 320, 45, 275, 85);
        } else {
          ctx.fillStyle = "#0F172A";
          ctx.font = "bold 32px sans-serif";
          ctx.fillText("Executive Talks", W - 280, 85);
        }

        // Top Left: ONE BIG GATHERING / 2,000+ HR PROFESSIONALS
        ctx.textAlign = "left";
        ctx.fillStyle = primaryColor || "#200E4B";
        ctx.font = "900 46px sans-serif";
        ctx.fillText("ONE BIG GATHERING", 55, 105);

        ctx.fillStyle = "#0F172A";
        ctx.font = "800 38px sans-serif";
        ctx.fillText("2,000+ HR PROFESSIONALS", 55, 160);

        // "I'm Attending" Vibrant Blue Pill Badge
        const attendingText = "I'm Attending";
        ctx.fillStyle = secondaryColor || "#0D6EFD";
        ctx.beginPath();
        ctx.roundRect(55, 192, 350, 60, 16);
        ctx.fill();

        ctx.fillStyle = "#FFFFFF";
        ctx.font = "900 30px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(attendingText, 55 + 175, 233);

        // Event Brand Lockup: AWARDS & CONNECT / Dynamic Event Heading Box
        ctx.textAlign = "left";
        ctx.fillStyle = "#475569";
        ctx.font = "800 19px sans-serif";
        ctx.fillText("AWARDS & CONNECT", 55, 305);

        // Dynamic Event Heading Box (Zero overlap for ANY event title)
        const boxX = 55;
        const boxY = 325;
        const boxW = 460;
        const boxH = 92;
        const boxR = 14;

        ctx.strokeStyle = "#0084FF";
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.roundRect(boxX, boxY, boxW, boxH, boxR);
        ctx.stroke();
        ctx.fillStyle = "#FFFFFF";
        ctx.fill();

        // Clean heading text: remove "AWARDS & CONNECT" prefix if duplicated in eventHeading
        let headingClean = (eventHeading || "HR RECALL 2K26")
          .replace(/^AWARDS\s*&\s*CONNECT\s*/i, "")
          .trim() || eventHeading;
        const headingWords = headingClean.split(/\s+/).filter(Boolean);

        // Calculate optimal font size dynamically so words NEVER collide and NEVER cross box border
        let fSize = 46;
        const wordGap = 16;

        const calculateTotalWidth = (size: number) => {
          ctx.font = `900 ${size}px sans-serif`;
          return headingWords.reduce((sum, w) => sum + ctx.measureText(w).width, 0) + (headingWords.length - 1) * wordGap;
        };

        let totalTextW = calculateTotalWidth(fSize);
        while (totalTextW > boxW - 36 && fSize > 20) {
          fSize -= 2;
          totalTextW = calculateTotalWidth(fSize);
        }

        // Render words perfectly centered horizontally and vertically in box with dynamic spacing
        let curWordX = boxX + (boxW - totalTextW) / 2;
        const textCenterY = boxY + boxH / 2 + fSize * 0.35;

        headingWords.forEach((word) => {
          ctx.font = `900 ${fSize}px sans-serif`;
          // If word is "HR" or year-like "2K26"/"2026", use vibrant sky blue, otherwise navy
          if (word.toUpperCase() === "HR" || /2K\d\d|\d{4}/i.test(word)) {
            ctx.fillStyle = "#0084FF";
          } else {
            ctx.fillStyle = "#0A1931";
          }
          ctx.fillText(word, curWordX, textCenterY);
          curWordX += ctx.measureText(word).width + wordGap;
        });

        // Subheading Tagline
        ctx.font = "bold 20px sans-serif";
        ctx.fillStyle = "#0F172A";
        ctx.fillText("Remembering 2026. ", 55, 455);
        ctx.fillStyle = "#0084FF";
        ctx.fillText("Calling 2027", 245, 455);

        // Center-Right Circular Avatar with Purple Ring, Red Accents & Dashed Orbit
        const cx = 785;
        const cy = 410;
        const cr = 180; // Inner photo radius
        const collarR = 220; // Outer collar radius

        // Outer Purple Ring Collar
        ctx.beginPath();
        ctx.arc(cx, cy, collarR, 0, Math.PI * 2);
        ctx.lineWidth = 36;
        ctx.strokeStyle = primaryColor || "#28107A";
        ctx.stroke();

        // White dashed circle orbit inside purple collar
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, collarR, 0, Math.PI * 2);
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = "rgba(255,255,255,0.95)";
        ctx.setLineDash([14, 10]);
        ctx.stroke();
        ctx.restore();

        // Red triangular wedge accents placed SAFELY on outer collar perimeter:
        // 1. Top-Right Accent (around 45 degrees):
        ctx.fillStyle = accentColor || "#EF4444";
        ctx.beginPath();
        ctx.moveTo(cx + 135, cy - 165);
        ctx.lineTo(cx + 195, cy - 205);
        ctx.lineTo(cx + 165, cy - 135);
        ctx.closePath();
        ctx.fill();

        // 2. Left Accent (around 200 degrees on left perimeter, far above name):
        ctx.beginPath();
        ctx.moveTo(cx - 155, cy + 130);
        ctx.lineTo(cx - 205, cy + 175);
        ctx.lineTo(cx - 130, cy + 165);
        ctx.closePath();
        ctx.fill();

        // Inner delegate photo
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, cr, 0, Math.PI * 2);
        ctx.clip();
        if (photoImg) {
          const asp = photoImg.width / photoImg.height;
          let dw = cr * 2;
          let dh = cr * 2;
          let dx = cx - cr;
          let dy = cy - cr;
          if (asp > 1) {
            dw = cr * 2 * asp;
            dx = cx - dw / 2;
          } else {
            dh = (cr * 2) / asp;
            dy = cy - dh / 2;
          }
          ctx.drawImage(photoImg, dx, dy, dw, dh);
        } else {
          ctx.fillStyle = "#1E293B";
          ctx.fillRect(cx - cr, cy - cr, cr * 2, cr * 2);
          ctx.fillStyle = "#FFFFFF";
          ctx.font = "bold 95px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(attendeeName.charAt(0) || "M", cx, cy + 32);
        }
        ctx.restore();

        // Details below circular photo: Formatted & Spaced to naturally meet bottom footer
        ctx.textAlign = "center";
        // Name in Forest Green
        ctx.fillStyle = "#1B4332";
        ctx.font = "900 46px sans-serif";
        ctx.fillText(attendeeName, cx, 700);

        // Designation in Dark Gray
        ctx.fillStyle = "#1E293B";
        ctx.font = "bold 27px sans-serif";
        ctx.fillText(attendeeDesignation, cx, 750);

        // Organization in Royal Blue
        ctx.fillStyle = "#2563EB";
        ctx.font = "900 29px sans-serif";
        ctx.fillText(attendeeCompany, cx, 796);

        // Bottom Left: REGISTER NOW button, QR Code & 4 Bullets (Expands down to meet footer)
        ctx.fillStyle = secondaryColor || "#0D6EFD";
        ctx.beginPath();
        ctx.roundRect(55, 520, 235, 52, 26);
        ctx.fill();

        ctx.fillStyle = "#FFFFFF";
        ctx.font = "900 22px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("REGISTER NOW", 172, 554);

        // QR Code
        if (qrImg) {
          ctx.drawImage(qrImg, 55, 605, 205, 205);
        }

        // 4 Bullets beside QR
        ctx.textAlign = "left";
        ctx.font = "italic bold 25px sans-serif";
        ctx.fillStyle = "#1E1B4B";
        const bulletItems = highlights.length > 0 ? highlights.slice(0, 4) : ["2000+ HR Pros", "50+ Speakers", "Awards", "Networking"];
        bulletItems.forEach((b, idx) => {
          ctx.fillText(`• ${b}`, 280, 655 + idx * 48);
        });

        // Bottom Full-Width Solid Purple Footer Bar (220px height, flush to bottom, zero white gap!)
        const fH = 220;
        const fy = H - fH;
        ctx.fillStyle = footerBg || "#28107A";
        ctx.fillRect(0, fy, W, fH);

        // Queries contact line
        ctx.fillStyle = "#E2E8F0";
        ctx.font = "600 24px sans-serif";
        ctx.textAlign = "left";
        ctx.fillText(`For queries & registration: ${contactEmail}`, 55, fy + 58);

        // Date line
        ctx.fillStyle = "#FFFFFF";
        ctx.font = "bold 25px sans-serif";
        ctx.fillText(`Date: ${dateText}`, 55, fy + 118);

        // Venue line
        ctx.fillStyle = "#FF4B4B";
        ctx.fillText(`📍:`, 55, fy + 172);
        ctx.fillStyle = "#FFFFFF";
        ctx.fillText(` ${venueText}`, 95, fy + 172);
      }

      // -----------------------------------------------------------
      // TEMPLATE: "dark-ruby-spotlight" (The Exact 2nd Image Model)
      // -----------------------------------------------------------
      else if (themeStyle === "dark-ruby-spotlight") {
        ctx.fillStyle = "#000000";
        ctx.fillRect(0, 0, W, H);

        // Sweeping glowing ruby red metallic spotlight on the right
        const grad = ctx.createRadialGradient(W * 0.95, H * 0.15, 60, W * 0.95, H * 0.15, 880);
        grad.addColorStop(0, "#C52222");
        grad.addColorStop(0.25, "#8B1010");
        grad.addColorStop(0.5, "#450A0A");
        grad.addColorStop(0.75, "#180305");
        grad.addColorStop(1, "#000000");
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, W, H);

        // Top Left Logo Card
        ctx.fillStyle = "#FFFFFF";
        ctx.beginPath();
        ctx.roundRect(40, 45, 305, 115, 20);
        ctx.fill();

        if (logoImg) {
          ctx.drawImage(logoImg, 45, 55, 295, 95);
        } else {
          ctx.fillStyle = "#0F172A";
          ctx.font = "bold 32px sans-serif";
          ctx.fillText("Executive Talks", 60, 110);
        }

        // Center circular delegate photo
        const cx = W / 2;
        const cy = 440;
        const cr = 225; // radius

        // Glowing ruby thin rim
        ctx.save();
        ctx.shadowColor = "#EF4444";
        ctx.shadowBlur = 45;
        ctx.strokeStyle = "rgba(239, 68, 68, 0.9)";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(cx, cy, cr + 2, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();

        // Photo clip
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, cr, 0, Math.PI * 2);
        ctx.clip();
        if (photoImg) {
          ctx.drawImage(photoImg, cx - cr, cy - cr, cr * 2, cr * 2);
        } else {
          ctx.fillStyle = "#1F2937";
          ctx.fillRect(cx - cr, cy - cr, cr * 2, cr * 2);
          ctx.fillStyle = "#FFFFFF";
          ctx.font = "bold 95px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(attendeeName.charAt(0) || "B", cx, cy + 30);
        }
        ctx.restore();

        // Below Circle: Large Bold White Name (e.g. Benjamin Shah)
        ctx.textAlign = "center";
        ctx.fillStyle = "#FFFFFF";
        ctx.font = "900 64px sans-serif";
        ctx.fillText(attendeeName, cx, 765);

        // Dark Ruby Pill Capsule Badge for Designation (e.g. Marketing Lead)
        const desigText = attendeeDesignation || "Executive Leader";
        ctx.font = "bold 32px sans-serif";
        const textWidth = ctx.measureText(desigText).width;
        const pillW = Math.max(textWidth + 80, 260);
        const pillH = 70;
        const pillX = cx - pillW / 2;
        const pillY = 800;

        ctx.fillStyle = "rgba(42, 8, 12, 0.85)";
        ctx.strokeStyle = "rgba(185, 28, 28, 0.8)";
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.roundRect(pillX, pillY, pillW, pillH, pillH / 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = "#F87171"; // soft coral / salmon
        ctx.fillText(desigText, cx, pillY + 46);

        // Organization if present
        if (attendeeCompany) {
          ctx.fillStyle = "#94A3B8";
          ctx.font = "900 24px sans-serif";
          ctx.fillText(attendeeCompany, cx, 915);
        }
      }

      // -----------------------------------------------------------
      // TEMPLATE: "vip-lanyard-pass" (The Exact VIP Lanyard Badge Pass Model)
      // -----------------------------------------------------------
      else if (themeStyle === "vip-lanyard-pass") {
        // 1. Overall Canvas Background: Deep dark atmospheric conference hall
        ctx.fillStyle = "#0C071E";
        ctx.fillRect(0, 0, W, H);

        // Ambient radial lighting gradient
        const bgGrad = ctx.createRadialGradient(W * 0.5, H * 0.35, 120, W * 0.5, H * 0.45, 800);
        bgGrad.addColorStop(0, "#220F44");
        bgGrad.addColorStop(0.5, "#140929");
        bgGrad.addColorStop(1, "#0B0418");
        ctx.fillStyle = bgGrad;
        ctx.fillRect(0, 0, W, H);

        // Soft atmospheric purple/blue bokeh glows in the background
        const drawBokeh = (bx: number, by: number, br: number, color: string) => {
          ctx.save();
          const g = ctx.createRadialGradient(bx, by, 0, bx, by, br);
          g.addColorStop(0, color);
          g.addColorStop(1, "transparent");
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(bx, by, br, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        };
        drawBokeh(160, 200, 150, "rgba(147, 51, 234, 0.18)");
        drawBokeh(920, 280, 180, "rgba(99, 102, 241, 0.15)");
        drawBokeh(860, 150, 120, "rgba(192, 132, 252, 0.15)");
        drawBokeh(120, 800, 140, "rgba(126, 34, 206, 0.12)");
        drawBokeh(960, 780, 160, "rgba(59, 130, 246, 0.12)");

        // 2. Top-Left Background Ambient Typography (as in uploaded image)
        ctx.save();
        ctx.textAlign = "left";
        ctx.fillStyle = "#FFFFFF";
        ctx.font = "900 24px sans-serif";
        ctx.fillText("FIRST TIME", 55, 65);
        ctx.font = "900 29px sans-serif";
        ctx.fillText("IN HYDERABAD!", 55, 96);
        ctx.fillStyle = "#E2E8F0";
        ctx.font = "bold 20px sans-serif";
        ctx.fillText("INDIA'S LARGEST", 55, 123);
        ctx.font = "900 23px sans-serif";
        ctx.fillText("HR GATHERING", 55, 149);

        // Neon violet curved stroke underline
        ctx.strokeStyle = "#C084FC";
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.moveTo(55, 165);
        ctx.bezierCurveTo(95, 172, 155, 166, 185, 158);
        ctx.stroke();
        ctx.restore();

        // 3. Card Position & Coordinates
        const cardW = 730;
        const cardH = 785;
        const cardX = (W - cardW) / 2 + 15;
        const cardY = 95;
        const cx = cardX + cardW / 2;

        // 4. Lanyard Straps Hanging Down Beneath Card
        ctx.save();
        const strapColor = "#F8FAFC";
        // Left Strap
        ctx.fillStyle = strapColor;
        ctx.beginPath();
        ctx.moveTo(cardX + 170, cardY + cardH - 10);
        ctx.lineTo(cardX + 225, cardY + cardH - 10);
        ctx.lineTo(cardX + 175, H);
        ctx.lineTo(cardX + 120, H);
        ctx.closePath();
        ctx.fill();

        // Right Strap
        ctx.beginPath();
        ctx.moveTo(cardX + 510, cardY + cardH - 10);
        ctx.lineTo(cardX + 565, cardY + cardH - 10);
        ctx.lineTo(cardX + 615, H);
        ctx.lineTo(cardX + 560, H);
        ctx.closePath();
        ctx.fill();

        // Subtle shadow on straps
        ctx.strokeStyle = "rgba(0,0,0,0.15)";
        ctx.lineWidth = 2;
        ctx.stroke();

        // Printed branding on strap
        ctx.fillStyle = "#4C1D95";
        ctx.font = "bold 15px sans-serif";
        ctx.save();
        ctx.translate(cardX + 175, cardY + cardH + 45);
        ctx.rotate(0.26);
        ctx.fillText("Executive Talks", 0, 0);
        ctx.restore();
        ctx.save();
        ctx.translate(cardX + 535, cardY + cardH + 45);
        ctx.rotate(-0.26);
        ctx.fillText("Executive Talks", 0, 0);
        ctx.restore();
        ctx.restore();

        // 5. Golden Metallic Lanyard Clip Clasp (At Top Center)
        ctx.save();
        ctx.shadowColor = "rgba(0, 0, 0, 0.4)";
        ctx.shadowBlur = 12;
        ctx.shadowOffsetY = 6;

        const goldGrad = ctx.createLinearGradient(cx - 30, cardY - 60, cx + 30, cardY + 25);
        goldGrad.addColorStop(0, "#FEF08A");
        goldGrad.addColorStop(0.3, "#F59E0B");
        goldGrad.addColorStop(0.7, "#D97706");
        goldGrad.addColorStop(1, "#78350F");

        // Top Gold Loop
        ctx.lineWidth = 10;
        ctx.strokeStyle = goldGrad;
        ctx.beginPath();
        ctx.arc(cx, cardY - 25, 26, Math.PI, Math.PI * 2);
        ctx.stroke();

        // Gold clasp body
        ctx.fillStyle = goldGrad;
        ctx.beginPath();
        ctx.roundRect(cx - 18, cardY - 26, 36, 42, 6);
        ctx.fill();

        // Gold swivel hook through the badge hole
        ctx.lineWidth = 7;
        ctx.strokeStyle = goldGrad;
        ctx.beginPath();
        ctx.arc(cx, cardY + 16, 17, 0, Math.PI);
        ctx.stroke();
        ctx.restore();

        // 6. The Main VIP Lanyard Badge Card
        ctx.save();
        ctx.shadowColor = "rgba(0, 0, 0, 0.65)";
        ctx.shadowBlur = 40;
        ctx.shadowOffsetY = 18;
        ctx.fillStyle = "#FFFFFF";
        ctx.beginPath();
        ctx.roundRect(cardX, cardY, cardW, cardH, 30);
        ctx.fill();
        ctx.restore();

        // Clip all card contents inside the rounded rectangle card
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(cardX, cardY, cardW, cardH, 30);
        ctx.clip();

        // White base fill
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(cardX, cardY, cardW, cardH);

        // --- TOP VIOLET / PURPLE WAVE ZONE ---
        const topGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + 380);
        topGrad.addColorStop(0, "#240046");
        topGrad.addColorStop(0.35, "#3C096C");
        topGrad.addColorStop(0.75, "#5A189A");
        topGrad.addColorStop(1, "#7B2CBF");
        ctx.fillStyle = topGrad;
        ctx.fillRect(cardX, cardY, cardW, 380);

        // Flowing wave ribbons across top section
        ctx.save();
        const waveGrad1 = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + 280);
        waveGrad1.addColorStop(0, "rgba(147, 51, 234, 0.0)");
        waveGrad1.addColorStop(0.5, "rgba(168, 85, 247, 0.35)");
        waveGrad1.addColorStop(1, "rgba(59, 130, 246, 0.45)");
        ctx.fillStyle = waveGrad1;
        ctx.beginPath();
        ctx.moveTo(cardX, cardY + 140);
        ctx.bezierCurveTo(cardX + 220, cardY + 60, cardX + 460, cardY + 260, cardX + cardW, cardY + 110);
        ctx.lineTo(cardX + cardW, cardY + 290);
        ctx.bezierCurveTo(cardX + 440, cardY + 360, cardX + 200, cardY + 200, cardX, cardY + 260);
        ctx.closePath();
        ctx.fill();
        ctx.restore();

        // Hole slot in the acrylic/plastic badge for the lanyard clasp
        ctx.save();
        ctx.fillStyle = "#0C071E";
        ctx.beginPath();
        ctx.roundRect(cx - 36, cardY + 12, 72, 16, 8);
        ctx.fill();
        ctx.strokeStyle = "rgba(255,255,255,0.2)";
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();

        // Top-Left Pill: Executive Talks Logo Container
        const logoBoxX = cardX + 28;
        const logoBoxY = cardY + 35;
        ctx.save();
        ctx.fillStyle = "#FFFFFF";
        ctx.beginPath();
        ctx.roundRect(logoBoxX, logoBoxY, 185, 50, 12);
        ctx.fill();
        ctx.strokeStyle = "rgba(255,255,255,0.6)";
        ctx.lineWidth = 1;
        ctx.stroke();

        if (logoImg) {
          ctx.drawImage(logoImg, logoBoxX + 8, logoBoxY + 6, 170, 38);
        } else {
          ctx.fillStyle = "#0F172A";
          ctx.font = "900 17px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText("Executive Talks", logoBoxX + 92, logoBoxY + 32);
        }
        ctx.restore();

        // Top-Right Pill: Date & Venue Container
        const metaBoxW = 215;
        const metaBoxH = 50;
        const metaBoxX = cardX + cardW - metaBoxW - 28;
        const metaBoxY = cardY + 35;
        ctx.save();
        ctx.fillStyle = "rgba(28, 10, 60, 0.72)";
        ctx.beginPath();
        ctx.roundRect(metaBoxX, metaBoxY, metaBoxW, metaBoxH, 12);
        ctx.fill();
        ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.fillStyle = "#FFFFFF";
        ctx.font = "bold 13.5px sans-serif";
        ctx.textAlign = "left";
        ctx.fillText(`📅  ${dateText}`, metaBoxX + 16, metaBoxY + 22);
        ctx.fillText(`📍  ${venueText}`, metaBoxX + 16, metaBoxY + 41);
        ctx.restore();

        // Main Headline: "I am attending"
        ctx.save();
        ctx.textAlign = "left";
        ctx.fillStyle = "#FFFFFF";
        ctx.font = "900 44px sans-serif";
        ctx.fillText("I am", cardX + 48, cardY + 128);
        ctx.fillText("attending", cardX + 48, cardY + 172);

        // Purple glowing curve below "attending"
        ctx.strokeStyle = "#C084FC";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(cardX + 48, cardY + 186);
        ctx.bezierCurveTo(cardX + 110, cardY + 192, cardX + 180, cardY + 186, cardX + 240, cardY + 182);
        ctx.stroke();
        ctx.restore();

        // Central Event White Container Box ("AWARDS & CONNECT HR RECALL 2K26")
        const eventCardW = cardW - 70;
        const eventCardH = 138;
        const eventCardX = cardX + 35;
        const eventCardY = cardY + 200;
        const ecX = eventCardX + eventCardW / 2;

        ctx.save();
        ctx.fillStyle = "#FFFFFF";
        ctx.shadowColor = "rgba(0, 0, 0, 0.22)";
        ctx.shadowBlur = 18;
        ctx.shadowOffsetY = 6;
        ctx.beginPath();
        ctx.roundRect(eventCardX, eventCardY, eventCardW, eventCardH, 20);
        ctx.fill();
        ctx.strokeStyle = "#E2E8F0";
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();

        // Inside Event White Box
        ctx.save();
        ctx.textAlign = "center";
        ctx.fillStyle = "#0F172A";
        ctx.font = "bold 15px sans-serif";
        ctx.fillText("AWARDS & CONNECT", ecX, eventCardY + 27);

        // Graphic frame for HR RECALL 2K26
        const frameW = 380;
        const frameH = 50;
        const frameX = ecX - frameW / 2;
        const frameY = eventCardY + 36;

        ctx.strokeStyle = "#1D4ED8";
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.roundRect(frameX, frameY, frameW, frameH, 10);
        ctx.stroke();

        ctx.font = "900 36px sans-serif";
        ctx.textAlign = "center";
        const fullHeading = (eventHeading || "HR RECALL 2K26").replace(/^AWARDS\s*&\s*CONNECT\s*/i, "");
        if (fullHeading.toUpperCase().includes("HR") && fullHeading.toUpperCase().includes("RECALL")) {
          ctx.fillStyle = "#2563EB";
          ctx.fillText("HR ", ecX - 110, frameY + 37);
          ctx.fillStyle = "#0F172A";
          ctx.fillText("RECALL", ecX + 5, frameY + 37);
          ctx.fillStyle = "#0284C7";
          ctx.fillText(" 2K26", ecX + 120, frameY + 37);
        } else {
          ctx.fillStyle = "#0F172A";
          ctx.fillText(fullHeading, ecX, frameY + 37);
        }

        ctx.font = "bold 15.5px sans-serif";
        ctx.fillStyle = "#0F172A";
        ctx.fillText(subHeading || "Remembering 2026. Calling 2027", ecX, eventCardY + 118);
        ctx.restore();

        // Dynamic Wave Boundary separating Purple top and White bottom
        ctx.save();
        ctx.fillStyle = "#FFFFFF";
        ctx.beginPath();
        ctx.moveTo(cardX, cardY + 355);
        ctx.bezierCurveTo(cardX + 220, cardY + 410, cardX + 460, cardY + 320, cardX + cardW, cardY + 375);
        ctx.lineTo(cardX + cardW, cardY + cardH);
        ctx.lineTo(cardX, cardY + cardH);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = "rgba(147, 51, 234, 0.4)";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(cardX, cardY + 355);
        ctx.bezierCurveTo(cardX + 220, cardY + 410, cardX + 460, cardY + 320, cardX + cardW, cardY + 375);
        ctx.stroke();
        ctx.restore();

        // --- BOTTOM WHITE ZONE: PHOTO & DELEGATE PROFILE ---
        const photoX = cardX + 40;
        const photoY = cardY + 395;
        const photoW = 215;
        const photoH = 250;

        // Photo Border & Drop Shadow
        ctx.save();
        ctx.shadowColor = "rgba(126, 34, 206, 0.3)";
        ctx.shadowBlur = 18;
        ctx.shadowOffsetY = 6;
        ctx.strokeStyle = "#7E22CE";
        ctx.lineWidth = 5.5;
        ctx.beginPath();
        ctx.roundRect(photoX, photoY, photoW, photoH, 20);
        ctx.stroke();
        ctx.restore();

        // Photo Image Clipping
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(photoX, photoY, photoW, photoH, 20);
        ctx.clip();
        if (photoImg) {
          const asp = photoImg.width / photoImg.height;
          let dw = photoW;
          let dh = photoH;
          let dx = photoX;
          let dy = photoY;
          if (asp > photoW / photoH) {
            dw = photoH * asp;
            dx = photoX - (dw - photoW) / 2;
          } else {
            dh = photoW / asp;
            dy = photoY - (dh - photoH) / 2;
          }
          ctx.drawImage(photoImg, dx, dy, dw, dh);
        } else {
          const avatarGrad = ctx.createLinearGradient(photoX, photoY, photoX + photoW, photoY + photoH);
          avatarGrad.addColorStop(0, "#3B0764");
          avatarGrad.addColorStop(1, "#1E1B4B");
          ctx.fillStyle = avatarGrad;
          ctx.fillRect(photoX, photoY, photoW, photoH);
          ctx.fillStyle = "#FFFFFF";
          ctx.font = "bold 90px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(attendeeName.charAt(0) || "A", photoX + photoW / 2, photoY + photoH / 2 + 32);
        }
        ctx.restore();

        // Delegate Profile Text (Right of Photo)
        const infoX = photoX + photoW + 35;
        const infoY = photoY + 50;

        ctx.save();
        ctx.textAlign = "left";
        ctx.fillStyle = "#0F172A";
        ctx.font = "900 36px sans-serif";
        const nameParts = attendeeName.split(" ");
        if (nameParts.length > 1) {
          const firstPart = nameParts.slice(0, -1).join(" ");
          const lastPart = nameParts[nameParts.length - 1] || "";
          ctx.fillText(firstPart, infoX, infoY);
          const firstW = ctx.measureText(firstPart + " ").width;
          ctx.fillStyle = "#2563EB";
          ctx.fillText(lastPart, infoX + firstW, infoY);
        } else {
          ctx.fillText(attendeeName, infoX, infoY);
        }

        ctx.fillStyle = "#7E22CE";
        ctx.font = "bold 23px sans-serif";
        ctx.fillText(attendeeDesignation, infoX, infoY + 48);

        ctx.fillStyle = "#0F172A";
        ctx.font = "900 26px sans-serif";
        ctx.fillText(attendeeCompany, infoX, infoY + 86);
        ctx.restore();

        // Hashtag at bottom of white card
        ctx.save();
        ctx.fillStyle = "#2E1065";
        ctx.font = "900 27px sans-serif";
        ctx.textAlign = "left";
        const dynamicHashtag = `#ETMBI${cleanEventSlug.toUpperCase().replace(/[^A-Z0-9]/g, "")}`;
        ctx.fillText(dynamicHashtag, photoX, cardY + cardH - 62);
        ctx.restore();

        // Bottom Edge Wave Ribbon on the card
        ctx.save();
        const bottomWaveGrad = ctx.createLinearGradient(cardX, cardY + cardH - 45, cardX + cardW, cardY + cardH);
        bottomWaveGrad.addColorStop(0, "#3B0764");
        bottomWaveGrad.addColorStop(0.5, "#6B21A8");
        bottomWaveGrad.addColorStop(1, "#9333EA");
        ctx.fillStyle = bottomWaveGrad;
        ctx.beginPath();
        ctx.moveTo(cardX, cardY + cardH - 12);
        ctx.bezierCurveTo(cardX + 220, cardY + cardH - 38, cardX + 480, cardY + cardH + 10, cardX + cardW, cardY + cardH - 16);
        ctx.lineTo(cardX + cardW, cardY + cardH);
        ctx.lineTo(cardX, cardY + cardH);
        ctx.closePath();
        ctx.fill();
        ctx.restore();

        ctx.restore(); // Release card clipping

        // --- 7. BOTTOM ACTION & SOCIAL FOOTER BAR (Below Badge Card) ---
        ctx.save();
        const regBtnW = 180;
        const regBtnH = 44;
        const regBtnX = 40;
        const regBtnY = 910;

        ctx.fillStyle = "#2E1065";
        ctx.beginPath();
        ctx.roundRect(regBtnX, regBtnY, regBtnW, regBtnH, 10);
        ctx.fill();

        ctx.fillStyle = "#FFFFFF";
        ctx.font = "900 17.5px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("REGISTER NOW", regBtnX + regBtnW / 2, regBtnY + 28);

        ctx.textAlign = "left";
        ctx.fillStyle = "#FFFFFF";
        ctx.font = "bold 19px sans-serif";
        ctx.fillText("For queries & registration:", regBtnX, 990);
        ctx.fillStyle = "#C084FC";
        ctx.font = "900 21px sans-serif";
        ctx.fillText(contactEmail, regBtnX, 1022);
        ctx.restore();

        // Center: Scannable High-Res QR Code
        ctx.save();
        const qrBoxW = 145;
        const qrBoxH = 145;
        const qrBoxX = W / 2 - qrBoxW / 2;
        const qrBoxY = 905;

        ctx.fillStyle = "#FFFFFF";
        ctx.shadowColor = "rgba(0, 0, 0, 0.4)";
        ctx.shadowBlur = 12;
        ctx.shadowOffsetY = 4;
        ctx.beginPath();
        ctx.roundRect(qrBoxX, qrBoxY, qrBoxW, qrBoxH, 12);
        ctx.fill();
        ctx.strokeStyle = "#C084FC";
        ctx.lineWidth = 1.5;
        ctx.stroke();

        if (qrImg) {
          ctx.drawImage(qrImg, qrBoxX + 6, qrBoxY + 6, qrBoxW - 12, qrBoxH - 12);
        }
        ctx.restore();

        // Right: FOLLOW US ON Button + Official Social Media Icons
        ctx.save();
        const folBtnW = 195;
        const folBtnH = 44;
        const folBtnX = W - folBtnW - 40;
        const folBtnY = 910;

        ctx.fillStyle = "#2E1065";
        ctx.beginPath();
        ctx.roundRect(folBtnX, folBtnY, folBtnW, folBtnH, 10);
        ctx.fill();

        ctx.fillStyle = "#FFFFFF";
        ctx.font = "900 17.5px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("FOLLOW US ON", folBtnX + folBtnW / 2, folBtnY + 28);

        // Social Media Icons Row: LinkedIn, Instagram, Facebook, X (Twitter)
        const iconY = 980;
        const iconSize = 38;
        const iconGap = 14;
        const totalSocialW = 4 * iconSize + 3 * iconGap;
        let iconStartX = folBtnX + folBtnW / 2 - totalSocialW / 2;

        // 1. LinkedIn (Blue Square)
        ctx.fillStyle = "#0A66C2";
        ctx.beginPath();
        ctx.roundRect(iconStartX, iconY, iconSize, iconSize, 8);
        ctx.fill();
        ctx.fillStyle = "#FFFFFF";
        ctx.font = "900 23px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("in", iconStartX + iconSize / 2, iconY + 28);

        // 2. Instagram (Gradient Pink Square)
        iconStartX += iconSize + iconGap;
        const igGrad = ctx.createLinearGradient(iconStartX, iconY + iconSize, iconStartX + iconSize, iconY);
        igGrad.addColorStop(0, "#F58529");
        igGrad.addColorStop(0.5, "#DD2A7B");
        igGrad.addColorStop(1, "#8134AF");
        ctx.fillStyle = igGrad;
        ctx.beginPath();
        ctx.roundRect(iconStartX, iconY, iconSize, iconSize, 10);
        ctx.fill();
        ctx.strokeStyle = "#FFFFFF";
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(iconStartX + iconSize / 2, iconY + iconSize / 2, 8, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = "#FFFFFF";
        ctx.beginPath();
        ctx.arc(iconStartX + iconSize - 9, iconY + 9, 2, 0, Math.PI * 2);
        ctx.fill();

        // 3. Facebook (Blue Circle)
        iconStartX += iconSize + iconGap;
        ctx.fillStyle = "#1877F2";
        ctx.beginPath();
        ctx.arc(iconStartX + iconSize / 2, iconY + iconSize / 2, iconSize / 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#FFFFFF";
        ctx.font = "bold 25px sans-serif";
        ctx.fillText("f", iconStartX + iconSize / 2 + 1, iconY + 28);

        // 4. X (Twitter) (Black Square with white 'X')
        iconStartX += iconSize + iconGap;
        ctx.fillStyle = "#000000";
        ctx.strokeStyle = "rgba(255,255,255,0.4)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(iconStartX, iconY, iconSize, iconSize, 8);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = "#FFFFFF";
        ctx.font = "900 20px sans-serif";
        ctx.fillText("𝕏", iconStartX + iconSize / 2, iconY + 27);

        ctx.restore();
      }

      // -----------------------------------------------------------
      // TEMPLATE 9: the original lanyard artwork (real hand, clip, straps, hall), with the delegate's
      // photo in its frame and name / designation / company right of the divider. HR Recall 2K26 uses
      // it as it is; for other events the printed event details are replaced with that event's.
      // -----------------------------------------------------------
      else if (themeStyle === "vip-lanyard-poster" && lanyardArtImg) {
        if (isHrRecallEvent) {
          ctx.drawImage(lanyardArtImg, 0, 0, W, H);
        } else {
          // The event-neutral version of the artwork (headline, date, event box, hashtag and QR removed);
          // the text is drawn at the artwork's own size, so positions are the ones measured on it.
          const AW = lanyardArtImg.width, AH = lanyardArtImg.height;
          const base = document.createElement("canvas");
          base.width = AW;
          base.height = AH;
          const b = base.getContext("2d")!;
          b.drawImage(lanyardArtImg, 0, 0);
          // Measured on 1131 x 1600; scale in case the file is re-exported at another size
          const sx = AW / 1131, sy = AH / 1600;

          const cityName =
            (rawCandidateCity || "").split(",")[0]!.trim() ||
            venueText.split(",").map((x) => x.trim()).filter((x) => x && !/^india$/i.test(x)).pop() ||
            "";
          const fit = (text: string, maxW: number, size: number, weight: string, min = 12): number => {
            let s = size;
            b.font = `${weight} ${s}px sans-serif`;
            while (s > min && b.measureText(text).width > maxW) {
              s -= 1;
              b.font = `${weight} ${s}px sans-serif`;
            }
            return s;
          };

          // 1. Date / venue box (the blank artwork keeps its border and icons)
          b.save();
          b.fillStyle = "#FFFFFF";
          b.textAlign = "left";
          b.textBaseline = "middle";
          fit(dateText, 222 * sx, Math.round(26 * sx), "600");
          b.fillText(dateText, 695 * sx, 239 * sy);
          const venueLine = cityName || venueText;
          fit(venueLine, 222 * sx, Math.round(26 * sx), "600");
          b.fillText(venueLine, 695 * sx, 273 * sy);
          b.restore();

          // 2. Event box (white, 297..829 x 497..707): this event's heading and subheading
          const ebX = 297 * sx, ebY = 497 * sy, ebW = 532 * sx, ebH = 210 * sy;
          b.save();
          const rawHeading = (lanyardHeading || "").trim();
          const hasPrefix = /^AWARDS\s*&\s*CONNECT/i.test(rawHeading);
          const mainHeading = rawHeading.replace(/^AWARDS\s*&\s*CONNECT\s*/i, "").trim().toUpperCase();
          const ebCx = ebX + ebW / 2;
          const innerW = ebW - 70 * sx;
          if (hasPrefix) {
            b.fillStyle = "#111827";
            b.textAlign = "right";
            b.textBaseline = "alphabetic";
            b.font = `800 ${Math.round(22 * sx)}px sans-serif`;
            b.fillText("AWARDS & CONNECT", ebX + ebW - 40 * sx, ebY + 44 * sy);
          }
          const sub = (lanyardSubHeading || "").trim();
          const top = ebY + (hasPrefix ? 56 : 28) * sy;
          const bottom = ebY + ebH - (sub ? 52 : 24) * sy;
          // Title in 1, 2 or 3 lines: whichever split allows the largest font in the box
          const words = mainHeading.split(/\s+/).filter(Boolean);
          const splits: string[][] = [[mainHeading]];
          for (let i = 1; i < words.length; i++) {
            splits.push([words.slice(0, i).join(" "), words.slice(i).join(" ")]);
            for (let j = i + 1; j < words.length; j++)
              splits.push([words.slice(0, i).join(" "), words.slice(i, j).join(" "), words.slice(j).join(" ")]);
          }
          b.font = "900 100px sans-serif";
          const bestByCount: { lines: string[]; size: number }[] = [];
          for (const lines of splits) {
            const widest = Math.max(...lines.map((l) => b.measureText(l).width));
            const size = Math.min((100 * innerW) / Math.max(widest, 1), (bottom - top) / (lines.length * 1.08), 70 * sx);
            const cur = bestByCount[lines.length];
            if (!cur || size > cur.size) bestByCount[lines.length] = { lines, size };
          }
          // Fewer lines unless more lines give a clearly larger font
          let chosen = bestByCount[1]!;
          for (const n of [2, 3]) {
            const c = bestByCount[n];
            if (c && c.size > chosen.size * 1.12) chosen = c;
          }
          const titleLines = chosen.lines;
          const tSize = Math.max(12, Math.floor(chosen.size));
          const lineH = tSize * 1.08;
          let ty = top + (bottom - top - lineH * titleLines.length) / 2 + tSize * 0.86;
          b.textAlign = "center";
          b.textBaseline = "alphabetic";
          b.font = `900 ${tSize}px sans-serif`;
          if (titleLines.length === 1 && words.length > 1) {
            // Like the artwork's "HR RECALL": first word blue, the rest dark
            const first = `${words[0]} `;
            const rest = words.slice(1).join(" ");
            const fw = b.measureText(first).width;
            const startX = ebCx - (fw + b.measureText(rest).width) / 2;
            b.textAlign = "left";
            b.fillStyle = "#1D4ED8";
            b.fillText(first, startX, ty);
            b.fillStyle = "#111827";
            b.fillText(rest, startX + fw, ty);
          } else {
            titleLines.forEach((line, i) => {
              b.fillStyle = i === 0 ? "#1D4ED8" : "#111827";
              b.fillText(line, ebCx, ty);
              ty += lineH;
            });
          }
          if (sub) {
            const subParts = sub.match(/^(.*?\.)\s*(.+)$/);
            const sSize = fit(sub, innerW, Math.round(25 * sx), "600", 12);
            b.font = `600 ${sSize}px sans-serif`;
            const sw = b.measureText(sub).width;
            let sxp = ebCx - sw / 2;
            const sYp = ebY + ebH - 26 * sy;
            b.textAlign = "left";
            if (subParts) {
              b.fillStyle = "#111827";
              b.fillText(subParts[1]! + " ", sxp, sYp);
              sxp += b.measureText(subParts[1]! + " ").width;
              b.fillStyle = "#2563EB";
              b.fillText(subParts[2]!, sxp, sYp);
            } else {
              b.fillStyle = "#111827";
              b.fillText(sub, sxp, sYp);
            }
          }
          b.restore();

          // 3. Hashtag under the photo
          const tagSource = (lanyardHeading || cleanEventSlug).replace(/^AWARDS\s*&\s*CONNECT\s*/i, "");
          const tagFull = tagSource.toUpperCase().replace(/[^A-Z0-9]/g, "");
          // Long titles become initials + year, e.g. "Procurement Leadership Summit & Excellence Awards 2026" -> PLSEA2026
          const tagWords = tagSource.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
          const tagShort =
            tagWords.filter((w) => !/^\d/.test(w)).map((w) => w[0]).join("") + tagWords.filter((w) => /^\d/.test(w)).join("");
          const hashtag = `#ETMBI${tagFull.length > 22 ? tagShort : tagFull}`;
          b.save();
          b.textAlign = "left";
          b.textBaseline = "middle";
          fit(hashtag, 760 * sx, Math.round(36 * sx), "900", 14);
          b.fillStyle = "#1E1B4B";
          b.fillText(hashtag, 181 * sx, 1161 * sy);
          b.restore();

          // 4. QR code in the footer: this event's registration link
          if (qrImg) {
            b.drawImage(qrImg, 672 * sx, 1427 * sy, 167 * sx, 167 * sx);
          }

          ctx.drawImage(base, 0, 0, W, H);
        }
        // Positions measured on the 1131 x 1600 artwork, scaled to the canvas
        const k = W / lanyardArtImg.width;
        const kY = H / lanyardArtImg.height;

        // Photo inside the purple frame (frame line stays visible around it)
        const pX = 243 * k, pY = 819 * kY, pW = 224 * k, pH = 304 * kY;
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(pX, pY, pW, pH, 14 * k);
        ctx.clip();
        if (photoImg) {
          const asp = photoImg.width / photoImg.height;
          let dw = pW, dh = pH, dx = pX, dy = pY;
          if (asp > pW / pH) {
            dw = pH * asp;
            dx = pX - (dw - pW) / 2;
          } else {
            dh = pW / asp;
            dy = pY - (dh - pH) / 2;
          }
          ctx.drawImage(photoImg, dx, dy, dw, dh);
        } else {
          ctx.fillStyle = "#EDE9FE";
          ctx.fillRect(pX, pY, pW, pH);
          ctx.fillStyle = "#4C1D95";
          ctx.font = `800 ${Math.round(110 * k)}px sans-serif`;
          ctx.textAlign = "center";
          ctx.fillText((attendeeName.trim().charAt(0) || "A").toUpperCase(), pX + pW / 2, pY + pH / 2 + 38 * k);
        }
        ctx.restore();

        // Delegate details right of the divider
        const infoX = 512 * k;
        const infoMaxW = (945 - 512) * k;
        const areaTop = 818 * kY, areaBottom = 1109 * kY;
        const wrap = (text: string, font: string, maxLines: number): string[] => {
          ctx.font = font;
          const words = text.split(/\s+/).filter(Boolean);
          const lines: string[] = [];
          let cur = "";
          for (const w of words) {
            const next = cur ? `${cur} ${w}` : w;
            if (ctx.measureText(next).width <= infoMaxW || !cur) cur = next;
            else {
              lines.push(cur);
              cur = w;
            }
          }
          if (cur) lines.push(cur);
          if (lines.length > maxLines) {
            const kept = lines.slice(0, maxLines);
            let last = kept[maxLines - 1]!;
            while (last.length > 1 && ctx.measureText(`${last}…`).width > infoMaxW) last = last.slice(0, -1);
            kept[maxLines - 1] = `${last.trimEnd()}…`;
            return kept;
          }
          return lines;
        };
        // Pick the largest name size that fits in two lines
        let nameSize = Math.round(46 * k);
        let nameLines = wrap(attendeeName, `900 ${nameSize}px sans-serif`, 2);
        while (nameSize > 26 * k && nameLines.some((l) => ctx.measureText(l).width > infoMaxW)) {
          nameSize -= 2;
          nameLines = wrap(attendeeName, `900 ${nameSize}px sans-serif`, 2);
        }
        const desigSize = Math.round(28 * k);
        const compSize = Math.round(28 * k);
        const desigLines = attendeeDesignation ? wrap(attendeeDesignation, `700 ${desigSize}px sans-serif`, 2) : [];
        const compLines = attendeeCompany ? wrap(attendeeCompany, `800 ${compSize}px sans-serif`, 2) : [];
        const nameLH = nameSize * 1.12, desigLH = desigSize * 1.3, compLH = compSize * 1.3;
        const accentGap = 34 * k;
        const blockH =
          nameLines.length * nameLH + accentGap + desigLines.length * desigLH + (compLines.length ? 8 * k : 0) + compLines.length * compLH;
        let ty = areaTop + Math.max(0, (areaBottom - areaTop - blockH) / 2);

        ctx.save();
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        ctx.fillStyle = "#1E1B4B";
        ctx.font = `900 ${nameSize}px sans-serif`;
        for (const l of nameLines) {
          ctx.fillText(l, infoX, ty);
          ty += nameLH;
        }
        // Purple-to-pink accent, matching the underline in the artwork
        const acc = ctx.createLinearGradient(infoX, 0, infoX + 120 * k, 0);
        acc.addColorStop(0, "#5B21B6");
        acc.addColorStop(1, "#D946EF");
        ctx.fillStyle = acc;
        ctx.beginPath();
        ctx.roundRect(infoX, ty + 10 * k, 120 * k, 6 * k, 3 * k);
        ctx.fill();
        ty += accentGap;
        ctx.fillStyle = "#6D28D9";
        ctx.font = `700 ${desigSize}px sans-serif`;
        for (const l of desigLines) {
          ctx.fillText(l, infoX, ty);
          ty += desigLH;
        }
        if (compLines.length) ty += 8 * k;
        ctx.fillStyle = "#334155";
        ctx.font = `800 ${compSize}px sans-serif`;
        for (const l of compLines) {
          ctx.fillText(l, infoX, ty);
          ty += compLH;
        }
        ctx.restore();
      }

      // -----------------------------------------------------------
      // TEMPLATE 9: "vip-lanyard-poster" (Portrait "I am attending" lanyard poster, A4 ratio)
      // Drawn version for events without their own artwork
      // -----------------------------------------------------------
      else if (themeStyle === "vip-lanyard-poster") {
        const NAVY = "#1E1B4B";
        const DEEP = "#2E1A87";

        // Shrinks the font until the text fits the given width
        const fitFont = (text: string, maxW: number, size: number, weight: string, min = 14): number => {
          let s = size;
          ctx.font = `${weight} ${s}px sans-serif`;
          while (s > min && ctx.measureText(text).width > maxW) {
            s -= 1;
            ctx.font = `${weight} ${s}px sans-serif`;
          }
          return s;
        };
        const coverDraw = (img: HTMLImageElement, x: number, y: number, w: number, h: number) => {
          const asp = img.width / img.height;
          let dw = w, dh = h, dx = x, dy = y;
          if (asp > w / h) {
            dw = h * asp;
            dx = x - (dw - w) / 2;
          } else {
            dh = w / asp;
            dy = y - (dh - h) / 2;
          }
          ctx.drawImage(img, dx, dy, dw, dh);
        };

        // 1. Background: blurred event / hall photo with a deep violet tint
        ctx.fillStyle = "#140A33";
        ctx.fillRect(0, 0, W, H);
        if (bgImg) {
          ctx.save();
          ctx.filter = "blur(5px) saturate(1.2)";
          coverDraw(bgImg, -20, -20, W + 40, H + 40);
          ctx.restore();
        }
        ctx.save();
        const tint = ctx.createLinearGradient(0, 0, W, H);
        tint.addColorStop(0, bgImg ? "rgba(30, 10, 80, 0.72)" : "#2A0F6B");
        tint.addColorStop(0.5, bgImg ? "rgba(60, 20, 140, 0.55)" : "#3B1A9A");
        tint.addColorStop(1, bgImg ? "rgba(20, 8, 60, 0.78)" : "#1A0B4A");
        ctx.fillStyle = tint;
        ctx.fillRect(0, 0, W, H);
        const spot = (bx: number, by: number, br: number, color: string) => {
          const g = ctx.createRadialGradient(bx, by, 0, bx, by, br);
          g.addColorStop(0, color);
          g.addColorStop(1, "rgba(0,0,0,0)");
          ctx.fillStyle = g;
          ctx.fillRect(bx - br, by - br, br * 2, br * 2);
        };
        spot(330, 60, 120, "rgba(167, 139, 250, 0.45)");
        spot(1000, 260, 90, "rgba(196, 181, 253, 0.5)");
        spot(1010, 600, 160, "rgba(129, 140, 248, 0.35)");
        spot(80, 420, 140, "rgba(147, 51, 234, 0.3)");
        ctx.restore();

        // 2. Top-left headline text
        // City name only ("Hyderabad", not "Hyderabad, India" or just "India")
        const cityName =
          (rawCandidateCity || "").split(",")[0]!.trim() ||
          venueText.split(",").map((x) => x.trim()).filter((x) => x && !/^india$/i.test(x)).pop() ||
          "Hyderabad";
        const cityWord = cityName.toUpperCase();
        ctx.save();
        ctx.textAlign = "left";
        ctx.fillStyle = "#F1F5F9";
        ctx.shadowColor = "rgba(0,0,0,0.35)";
        ctx.shadowBlur = 6;
        ctx.font = "800 33px sans-serif";
        ctx.fillText("FIRST TIME", 24, 52);
        fitFont(`IN ${cityWord}!`, 260, 33, "800");
        ctx.fillText(`IN ${cityWord}!`, 24, 90);
        ctx.font = "800 33px sans-serif";
        ctx.fillText("INDIA'S LARGEST", 24, 128);
        ctx.fillText("HR GATHERING", 24, 166);
        ctx.shadowBlur = 0;
        const ul = ctx.createLinearGradient(24, 0, 230, 0);
        ul.addColorStop(0, "#A855F7");
        ul.addColorStop(1, "#EC4899");
        ctx.strokeStyle = ul;
        ctx.lineWidth = 4;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(26, 186);
        ctx.quadraticCurveTo(110, 172, 215, 170);
        ctx.stroke();
        ctx.restore();

        // 3. Card geometry
        const cardX = 156;
        const cardY = 186;
        const cardW = 768;
        const cardH = 1046;
        const cx = cardX + cardW / 2;
        const cardR = 34;

        // 4. Hand behind the card (palm + fingers on the left edge)
        const skin = ctx.createLinearGradient(0, 620, 220, 1250);
        skin.addColorStop(0, "#F6C9A8");
        skin.addColorStop(0.5, "#E8A986");
        skin.addColorStop(1, "#C98462");
        ctx.save();
        ctx.fillStyle = skin;
        ctx.shadowColor = "rgba(0,0,0,0.35)";
        ctx.shadowBlur = 18;
        ctx.beginPath();
        ctx.moveTo(-10, 760);
        ctx.bezierCurveTo(40, 690, 110, 640, cardX + 30, 630);
        ctx.lineTo(cardX + 30, 1250);
        ctx.bezierCurveTo(110, 1260, 40, 1300, -10, 1380);
        ctx.closePath();
        ctx.fill();
        ctx.restore();

        // 5. Lanyard straps under the card
        const drawStrap = (topX: number, dir: number) => {
          ctx.save();
          ctx.fillStyle = "#F8FAFC";
          ctx.shadowColor = "rgba(0,0,0,0.3)";
          ctx.shadowBlur = 10;
          ctx.beginPath();
          ctx.moveTo(topX, cardY + cardH - 20);
          ctx.lineTo(topX + 92, cardY + cardH - 20);
          ctx.lineTo(topX + 92 + dir * 40, 1360);
          ctx.lineTo(topX + dir * 40, 1360);
          ctx.closePath();
          ctx.fill();
          ctx.shadowBlur = 0;
          ctx.translate(topX + 46 + dir * 22, cardY + cardH + 55);
          ctx.rotate(Math.PI / 2 - dir * 0.33);
          ctx.textAlign = "center";
          ctx.fillStyle = "#3B0764";
          ctx.font = "900 22px sans-serif";
          ctx.fillText("Executive Talks", 0, 8);
          ctx.restore();
        };
        drawStrap(cardX + 85, -1);
        drawStrap(cardX + cardW - 300, 1);

        // 6. Card body with shadow
        ctx.save();
        ctx.shadowColor = "rgba(0,0,0,0.55)";
        ctx.shadowBlur = 45;
        ctx.shadowOffsetY = 20;
        ctx.fillStyle = "#FFFFFF";
        ctx.beginPath();
        ctx.roundRect(cardX, cardY, cardW, cardH, cardR);
        ctx.fill();
        ctx.restore();

        ctx.save();
        ctx.beginPath();
        ctx.roundRect(cardX, cardY, cardW, cardH, cardR);
        ctx.clip();

        // Purple top zone
        const topH = 560;
        const topGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + topH);
        topGrad.addColorStop(0, "#3B0FA8");
        topGrad.addColorStop(0.45, "#5B21B6");
        topGrad.addColorStop(1, "#4C1D95");
        ctx.fillStyle = topGrad;
        ctx.fillRect(cardX, cardY, cardW, topH);

        // Flowing line waves (right side), like the reference poster
        ctx.save();
        ctx.lineWidth = 1.2;
        for (let i = 0; i < 26; i++) {
          const t = i / 25;
          ctx.strokeStyle = `rgba(${Math.round(140 + 60 * t)}, ${Math.round(120 + 80 * (1 - t))}, 255, ${0.18 + 0.3 * t})`;
          ctx.beginPath();
          ctx.moveTo(cardX + 330, cardY + 230 + i * 5);
          ctx.bezierCurveTo(cardX + 480, cardY + 120 + i * 9, cardX + 600, cardY + 420 - i * 6, cardX + cardW + 10, cardY + 300 + i * 4);
          ctx.stroke();
        }
        ctx.restore();

        // Lanyard slot
        ctx.fillStyle = "#1E0B4B";
        ctx.beginPath();
        ctx.roundRect(cx - 55, cardY + 14, 110, 26, 13);
        ctx.fill();

        // Logo pill (top-left)
        const lgX = cardX + 42, lgY = cardY + 16, lgW = 278, lgH = 84;
        ctx.save();
        ctx.fillStyle = "#FFFFFF";
        ctx.shadowColor = "rgba(0,0,0,0.2)";
        ctx.shadowBlur = 10;
        ctx.beginPath();
        ctx.roundRect(lgX, lgY, lgW, lgH, 14);
        ctx.fill();
        ctx.restore();
        if (logoImg) {
          const s = Math.min((lgW - 24) / logoImg.width, (lgH - 16) / logoImg.height);
          const lw = logoImg.width * s, lh = logoImg.height * s;
          ctx.drawImage(logoImg, lgX + (lgW - lw) / 2, lgY + (lgH - lh) / 2, lw, lh);
        } else {
          ctx.fillStyle = NAVY;
          ctx.font = "900 28px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText("Executive Talks", lgX + lgW / 2, lgY + 52);
        }

        // Date & venue box (top-right)
        const dbW = 292, dbH = 78, dbX = cardX + cardW - dbW - 34, dbY = cardY + 22;
        ctx.save();
        ctx.strokeStyle = "rgba(255,255,255,0.9)";
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.roundRect(dbX, dbY, dbW, dbH, 14);
        ctx.stroke();
        ctx.fillStyle = "#FFFFFF";
        ctx.textAlign = "left";
        // calendar icon
        ctx.strokeStyle = "#FFFFFF";
        ctx.lineWidth = 2;
        ctx.strokeRect(dbX + 18, dbY + 14, 20, 19);
        ctx.fillRect(dbX + 18, dbY + 14, 20, 5);
        // pin icon
        ctx.beginPath();
        ctx.arc(dbX + 28, dbY + 50, 8, Math.PI, 0);
        ctx.lineTo(dbX + 28, dbY + 66);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = "#4C1D95";
        ctx.beginPath();
        ctx.arc(dbX + 28, dbY + 50, 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#FFFFFF";
        fitFont(dateText, dbW - 66, 24, "600", 14);
        ctx.fillText(dateText, dbX + 52, dbY + 32);
        const venueShort = venueText.length > 26 ? cityName : venueText;
        fitFont(venueShort, dbW - 66, 24, "600", 14);
        ctx.fillText(venueShort, dbX + 52, dbY + 64);
        ctx.restore();

        // "I am attending"
        ctx.save();
        ctx.fillStyle = "#FFFFFF";
        ctx.textAlign = "left";
        ctx.shadowColor = "rgba(0,0,0,0.25)";
        ctx.shadowBlur = 8;
        ctx.font = "800 84px sans-serif";
        ctx.fillText("I am", cardX + 104, cardY + 182);
        ctx.fillText("attending", cardX + 104, cardY + 262);
        ctx.shadowBlur = 0;
        const ug = ctx.createLinearGradient(cardX + 100, 0, cardX + 400, 0);
        ug.addColorStop(0, "#A855F7");
        ug.addColorStop(1, "#EC4899");
        ctx.strokeStyle = ug;
        ctx.lineWidth = 6;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(cardX + 100, cardY + 296);
        ctx.quadraticCurveTo(cardX + 220, cardY + 276, cardX + 390, cardY + 280);
        ctx.stroke();
        ctx.restore();

        // Event box
        const ebX = cardX + 134, ebY = cardY + 310, ebW = 500, ebH = 200;
        const ebCx = ebX + ebW / 2;
        ctx.save();
        ctx.fillStyle = "#FFFFFF";
        ctx.shadowColor = "rgba(0,0,0,0.25)";
        ctx.shadowBlur = 16;
        ctx.beginPath();
        ctx.roundRect(ebX, ebY, ebW, ebH, 30);
        ctx.fill();
        ctx.restore();

        const rawHeading = (eventHeading || "HR RECALL 2K26").trim();
        const hasAwardsPrefix = /^AWARDS\s*&\s*CONNECT/i.test(rawHeading);
        const mainHeading = rawHeading.replace(/^AWARDS\s*&\s*CONNECT\s*/i, "").trim() || "HR RECALL 2K26";
        ctx.save();
        ctx.textAlign = "right";
        ctx.fillStyle = "#111827";
        ctx.font = "800 22px sans-serif";
        ctx.fillText(hasAwardsPrefix ? "AWARDS & CONNECT" : "", ebX + ebW - 50, ebY + 38);

        const yearMatch = mainHeading.match(/^(.*?)\s+(\d{4}|\dK\d{2})$/i);
        const titlePart = (yearMatch ? yearMatch[1] : mainHeading)!.toUpperCase();
        const yearPart = yearMatch ? yearMatch[2]!.toUpperCase() : "";
        const words = titlePart.split(/\s+/);
        ctx.textAlign = "left";
        const tSize = fitFont(titlePart.replace(/\s+/g, " "), ebW - 70, 74, "900", 28);
        ctx.font = `900 ${tSize}px sans-serif`;
        const firstWord = words.length > 1 ? words[0]! : "";
        const restWords = words.length > 1 ? words.slice(1).join(" ") : titlePart;
        const fullW = ctx.measureText(firstWord ? `${firstWord}${restWords}` : restWords).width;
        let tx = ebCx - fullW / 2;
        const titleY = ebY + 40 + tSize * 0.85;
        if (firstWord) {
          const fwGrad = ctx.createLinearGradient(tx, 0, tx + ctx.measureText(firstWord).width, 0);
          fwGrad.addColorStop(0, "#1D4ED8");
          fwGrad.addColorStop(1, "#2563EB");
          ctx.fillStyle = fwGrad;
          ctx.fillText(firstWord, tx, titleY);
          tx += ctx.measureText(firstWord).width;
        }
        ctx.fillStyle = "#111827";
        ctx.fillText(restWords, tx, titleY);
        if (yearPart) {
          ctx.save();
          ctx.textAlign = "right";
          ctx.font = `italic 900 ${Math.round(tSize * 0.72)}px sans-serif`;
          const yGrad = ctx.createLinearGradient(ebX + ebW - 230, 0, ebX + ebW - 50, 0);
          yGrad.addColorStop(0, "#1D4ED8");
          yGrad.addColorStop(1, "#3B82F6");
          ctx.fillStyle = yGrad;
          ctx.fillText(yearPart, ebX + ebW - 50, titleY + tSize * 0.68);
          ctx.restore();
        }
        // Subheading: second sentence in blue (e.g. "Remembering 2026. Calling 2027")
        const sub = subHeading || "";
        const subParts = sub.match(/^(.*?\.)\s*(.+)$/);
        ctx.textAlign = "left";
        const subFont = fitFont(sub, ebW - 50, 25, "600", 14);
        ctx.font = `600 ${subFont}px sans-serif`;
        const subW = ctx.measureText(sub).width;
        let sx = ebCx - subW / 2;
        const sy = ebY + ebH - 22;
        if (subParts) {
          ctx.fillStyle = "#111827";
          ctx.fillText(subParts[1]! + " ", sx, sy);
          sx += ctx.measureText(subParts[1]! + " ").width;
          ctx.fillStyle = "#2563EB";
          ctx.fillText(subParts[2]!, sx, sy);
        } else {
          ctx.fillStyle = "#111827";
          ctx.fillText(sub, sx, sy);
        }
        ctx.restore();

        // White wave separating purple top and white bottom
        ctx.save();
        ctx.fillStyle = "#FFFFFF";
        ctx.beginPath();
        ctx.moveTo(cardX, cardY + 540);
        ctx.bezierCurveTo(cardX + 250, cardY + 600, cardX + 520, cardY + 500, cardX + cardW, cardY + 545);
        ctx.lineTo(cardX + cardW, cardY + cardH);
        ctx.lineTo(cardX, cardY + cardH);
        ctx.closePath();
        ctx.fill();
        ctx.restore();

        // Photo with purple frame
        const pX = cardX + 72, pY = cardY + 592, pW = 228, pH = 300;
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(pX, pY, pW, pH, 16);
        ctx.clip();
        if (photoImg) {
          coverDraw(photoImg, pX, pY, pW, pH);
        } else {
          const av = ctx.createLinearGradient(pX, pY, pX + pW, pY + pH);
          av.addColorStop(0, "#4C1D95");
          av.addColorStop(1, "#1E1B4B");
          ctx.fillStyle = av;
          ctx.fillRect(pX, pY, pW, pH);
          ctx.fillStyle = "#FFFFFF";
          ctx.font = "bold 110px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(attendeeName.charAt(0) || "A", pX + pW / 2, pY + pH / 2 + 38);
        }
        ctx.restore();
        ctx.strokeStyle = "#5B21B6";
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.roundRect(pX, pY, pW, pH, 16);
        ctx.stroke();

        // Vertical divider
        const dvX = pX + pW + 18;
        const dvGrad = ctx.createLinearGradient(0, pY, 0, pY + pH);
        dvGrad.addColorStop(0, "#4C1D95");
        dvGrad.addColorStop(1, "#7C3AED");
        ctx.fillStyle = dvGrad;
        ctx.fillRect(dvX, pY, 5, pH - 16);

        // Delegate details
        const infoX = dvX + 30;
        const infoMaxW = cardX + cardW - 36 - infoX;
        ctx.save();
        ctx.textAlign = "left";
        ctx.fillStyle = "#0F172A";
        fitFont(attendeeName, infoMaxW, 27, "800", 16);
        ctx.fillText(attendeeName, infoX, pY + 90);
        const dsFont = fitFont(attendeeDesignation, infoMaxW, 22, "700", 13);
        const dsW = Math.min(ctx.measureText(attendeeDesignation).width, infoMaxW);
        const dsGrad = ctx.createLinearGradient(infoX, 0, infoX + Math.max(dsW, 1), 0);
        dsGrad.addColorStop(0, "#E11D48");
        dsGrad.addColorStop(1, "#7C3AED");
        ctx.fillStyle = dsGrad;
        ctx.font = `700 ${dsFont}px sans-serif`;
        ctx.fillText(attendeeDesignation, infoX, pY + 172);
        ctx.fillStyle = "#1E293B";
        fitFont(attendeeCompany, infoMaxW, 22, "700", 13);
        ctx.fillText(attendeeCompany, infoX, pY + 204);
        ctx.restore();

        // Hashtag
        const tagSource = (eventHeading || attendee.event_title || cleanEventSlug).replace(/^AWARDS\s*&\s*CONNECT\s*/i, "");
        const hashtag = `#ETMBI${tagSource.toUpperCase().replace(/[^A-Z0-9]/g, "")}`;
        ctx.fillStyle = "#0F172A";
        fitFont(hashtag, cardW - 60, 38, "900", 18);
        ctx.textAlign = "left";
        ctx.fillText(hashtag, cardX + 18, pY + pH + 48);

        // Bottom purple wave
        const bwGrad = ctx.createLinearGradient(cardX, 0, cardX + cardW, 0);
        bwGrad.addColorStop(0, "#5B21B6");
        bwGrad.addColorStop(0.6, "#7C3AED");
        bwGrad.addColorStop(1, "#C026D3");
        ctx.fillStyle = bwGrad;
        ctx.beginPath();
        ctx.moveTo(cardX, cardY + cardH - 105);
        ctx.bezierCurveTo(cardX + 260, cardY + cardH - 70, cardX + 520, cardY + cardH - 40, cardX + cardW, cardY + cardH - 95);
        ctx.lineTo(cardX + cardW, cardY + cardH);
        ctx.lineTo(cardX, cardY + cardH);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = "rgba(255,255,255,0.35)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(cardX, cardY + cardH - 70);
        ctx.bezierCurveTo(cardX + 260, cardY + cardH - 40, cardX + 520, cardY + cardH - 15, cardX + cardW, cardY + cardH - 65);
        ctx.stroke();

        ctx.restore(); // release card clip

        // 7. Gold lanyard clip at the top
        ctx.save();
        const gold = ctx.createLinearGradient(cx - 60, 0, cx + 60, 0);
        gold.addColorStop(0, "#7C4A03");
        gold.addColorStop(0.3, "#F5C451");
        gold.addColorStop(0.55, "#FFF3B0");
        gold.addColorStop(0.8, "#D99A1E");
        gold.addColorStop(1, "#7C4A03");
        ctx.shadowColor = "rgba(0,0,0,0.5)";
        ctx.shadowBlur = 14;
        ctx.shadowOffsetY = 6;
        ctx.strokeStyle = gold;
        ctx.lineWidth = 16;
        ctx.lineJoin = "round";
        // upper loop
        ctx.beginPath();
        ctx.roundRect(cx - 62, 28, 124, 110, 30);
        ctx.stroke();
        // stem
        ctx.fillStyle = gold;
        ctx.beginPath();
        ctx.roundRect(cx - 14, -10, 28, 60, 8);
        ctx.fill();
        // lower hook through the slot
        ctx.beginPath();
        ctx.roundRect(cx - 34, 120, 68, 92, 22);
        ctx.stroke();
        ctx.restore();

        // 8. Thumb in front of the card
        ctx.save();
        ctx.shadowColor = "rgba(0,0,0,0.3)";
        ctx.shadowBlur = 12;
        ctx.fillStyle = skin;
        ctx.beginPath();
        ctx.moveTo(40, 760);
        ctx.bezierCurveTo(90, 700, 150, 660, cardX + 40, 640);
        ctx.bezierCurveTo(cardX + 80, 632, cardX + 92, 676, cardX + 62, 700);
        ctx.bezierCurveTo(cardX + 10, 742, 120, 790, 90, 830);
        ctx.closePath();
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.fillStyle = "rgba(255, 228, 214, 0.85)";
        ctx.beginPath();
        ctx.ellipse(cardX + 52, 662, 20, 14, -0.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        // 9. White footer: Register Now + contact | QR | Follow Us + socials
        const fY = 1352;
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, fY, W, H - fY);

        ctx.save();
        ctx.fillStyle = DEEP;
        ctx.beginPath();
        ctx.roundRect(36, fY + 16, 214, 58, 10);
        ctx.fill();
        ctx.fillStyle = "#FFFFFF";
        ctx.textAlign = "center";
        fitFont(ctaText, 190, 24, "500", 14);
        ctx.fillText(ctaText, 36 + 107, fY + 54);
        ctx.textAlign = "left";
        ctx.fillStyle = "#3B2A9E";
        ctx.font = "800 29px sans-serif";
        ctx.fillText("For queries & registration:", 24, fY + 118);
        fitFont(contactEmail, 590, 29, "800", 16);
        ctx.fillText(contactEmail, 24, fY + 152);
        ctx.restore();

        if (qrImg) {
          ctx.drawImage(qrImg, 640, fY + 10, 158, 158);
        }

        ctx.save();
        const fbX = 840, fbW = 214;
        ctx.fillStyle = DEEP;
        ctx.beginPath();
        ctx.roundRect(fbX, fY + 18, fbW, 58, 10);
        ctx.fill();
        ctx.fillStyle = "#FFFFFF";
        ctx.textAlign = "center";
        ctx.font = "500 24px sans-serif";
        ctx.fillText("FOLLOW US ON", fbX + fbW / 2, fY + 56);
        const iS = 44, iG = 12, iY = fY + 98;
        let ix = fbX + fbW / 2 - (4 * iS + 3 * iG) / 2;
        // LinkedIn
        ctx.fillStyle = "#0A66C2";
        ctx.beginPath();
        ctx.roundRect(ix, iY, iS, iS, 8);
        ctx.fill();
        ctx.fillStyle = "#FFFFFF";
        ctx.font = "900 26px sans-serif";
        ctx.fillText("in", ix + iS / 2, iY + 32);
        // Instagram
        ix += iS + iG;
        const ig = ctx.createLinearGradient(ix, iY + iS, ix + iS, iY);
        ig.addColorStop(0, "#F58529");
        ig.addColorStop(0.5, "#DD2A7B");
        ig.addColorStop(1, "#8134AF");
        ctx.fillStyle = ig;
        ctx.beginPath();
        ctx.roundRect(ix, iY, iS, iS, 12);
        ctx.fill();
        ctx.strokeStyle = "#FFFFFF";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.roundRect(ix + 9, iY + 9, iS - 18, iS - 18, 8);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(ix + iS / 2, iY + iS / 2, 6.5, 0, Math.PI * 2);
        ctx.stroke();
        // Facebook
        ix += iS + iG;
        ctx.fillStyle = "#1877F2";
        ctx.beginPath();
        ctx.arc(ix + iS / 2, iY + iS / 2, iS / 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#FFFFFF";
        ctx.font = "900 30px sans-serif";
        ctx.fillText("f", ix + iS / 2 + 2, iY + 34);
        // X
        ix += iS + iG;
        ctx.strokeStyle = "#111111";
        ctx.lineWidth = 4;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(ix + 8, iY + 6);
        ctx.lineTo(ix + iS - 8, iY + iS - 6);
        ctx.moveTo(ix + iS - 8, iY + 6);
        ctx.lineTo(ix + 8, iY + iS - 6);
        ctx.stroke();
        ctx.restore();
      }

      // -----------------------------------------------------------
      // TEMPLATE 5: "cyber-tech-conclave" (Electric Cyan Tech Conclave)
      // -----------------------------------------------------------
      else {
        // Dark Tech Conclave
        ctx.fillStyle = "#030712";
        ctx.fillRect(0, 0, W, H);

        // Tech grid lines or corner accents
        ctx.strokeStyle = "rgba(6,182,212,0.3)";
        ctx.lineWidth = 2;
        ctx.strokeRect(40, 40, W - 80, H - 80);

        // Top Banner
        if (logoImg) {
          ctx.drawImage(logoImg, 60, 60, 220, 70);
        }

        ctx.fillStyle = primaryColor;
        ctx.font = "900 20px monospace";
        ctx.textAlign = "left";
        ctx.fillText("[ OFFICIAL ATTENDEE BADGE ]", 60, 180);

        ctx.fillStyle = "#FFFFFF";
        ctx.font = "900 40px sans-serif";
        ctx.fillText(topTagline, 60, 230);

        ctx.fillStyle = "#38BDF8";
        ctx.font = "900 36px sans-serif";
        ctx.fillText(eventHeading, 60, 280);

        // Hex / Circular Cyber Photo
        const cx = W * 0.76;
        const cy = 460;
        const cr = 180;

        // Glowing cyan ring
        ctx.beginPath();
        ctx.arc(cx, cy, cr + 10, 0, Math.PI * 2);
        ctx.fillStyle = primaryColor;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(cx, cy, cr + 4, 0, Math.PI * 2);
        ctx.fillStyle = "#030712";
        ctx.fill();

        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, cr, 0, Math.PI * 2);
        ctx.clip();
        if (photoImg) {
          ctx.drawImage(photoImg, cx - cr, cy - cr, cr * 2, cr * 2);
        } else {
          ctx.fillStyle = "#1E293B";
          ctx.fillRect(cx - cr, cy - cr, cr * 2, cr * 2);
          ctx.fillStyle = "#FFFFFF";
          ctx.font = "bold 80px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(attendeeName.charAt(0) || "E", cx, cy + 25);
        }
        ctx.restore();

        // Cyber Badge Pill
        ctx.fillStyle = primaryColor;
        ctx.beginPath();
        ctx.roundRect(cx - 130, cy + cr - 20, 260, 44, 10);
        ctx.fill();
        ctx.fillStyle = "#000000";
        ctx.font = "900 17px monospace";
        ctx.textAlign = "center";
        ctx.fillText(badgeText, cx, cy + cr + 8);

        // Attendee Details on Left
        ctx.textAlign = "left";
        ctx.fillStyle = "#FFFFFF";
        ctx.font = "900 44px sans-serif";
        ctx.fillText(attendeeName, 60, 390);

        ctx.fillStyle = accentColor;
        ctx.font = "bold 26px sans-serif";
        ctx.fillText(attendeeDesignation, 60, 435);

        ctx.fillStyle = "#94A3B8";
        ctx.font = "900 28px sans-serif";
        ctx.fillText(attendeeCompany, 60, 475);

        // Tech Bullet Tags
        let by = 550;
        highlights.forEach((h) => {
          ctx.fillStyle = "rgba(6,182,212,0.15)";
          ctx.beginPath();
          ctx.roundRect(60, by, 380, 40, 8);
          ctx.fill();
          ctx.strokeStyle = "rgba(6,182,212,0.4)";
          ctx.stroke();

          ctx.fillStyle = "#38BDF8";
          ctx.font = "bold 18px monospace";
          ctx.fillText(`> ${h}`, 80, by + 26);
          by += 50;
        });

        // Bottom QR Section
        if (qrImg) {
          ctx.drawImage(qrImg, 60, 780, 160, 160);
        }

        ctx.fillStyle = primaryColor;
        ctx.beginPath();
        ctx.roundRect(250, 820, 240, 50, 10);
        ctx.fill();
        ctx.fillStyle = "#000000";
        ctx.font = "900 20px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(ctaText, 370, 853);

        // Footer
        ctx.fillStyle = footerBg;
        ctx.fillRect(40, H * 0.90, W - 80, H * 0.08);
        ctx.fillStyle = "#FFFFFF";
        ctx.font = "bold 20px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(`📅 ${dateText}   |   📍 ${venueText}   |   ✉️ ${contactEmail}`, W / 2, H * 0.95);
      }

      // Create Blob & File with high reliability
      return new Promise((resolve) => {
        canvas.toBlob((blob) => {
          if (!blob) {
            resolve(null);
            return;
          }
          const safeName = attendeeName.toLowerCase().replace(/[^a-z0-9]/g, "-") || "attendee";
          const fileName = `ETMedia-Promotion-Badge-${safeName}.png`;
          const file = new File([blob], fileName, { type: "image/png" });
          const dataUri = canvas.toDataURL("image/png");
          resolve({ blob, file, dataUri });
        }, "image/png");
      });
    } catch (err: any) {
      console.error("Export error:", err);
      toast.error("Failed to generate download image: " + err.message);
      return null;
    } finally {
      setExporting(false);
    }
  };

  const dataUriToBlob = (uri: string): Blob | null => {
    try {
      const [head, b64] = uri.split(",");
      const mime = head?.match(/data:([^;]+)/)?.[1] || "image/png";
      const bin = atob(b64 || "");
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new Blob([bytes], { type: mime });
    } catch {
      return null;
    }
  };

  // Download: uses the poster that is already rendered, so the click is still the user's own action
  // (an extra await here made browsers block the download / new tab). Phones and in-app browsers
  // (Gmail, WhatsApp, Instagram) often ignore downloads, so there the poster also opens full screen
  // with a "long-press → Save image" hint.
  const handleDownloadImage = async () => {
    const fileName = `ETMedia-Promotion-Badge-${attendeeName.toLowerCase().replace(/[^a-z0-9]/g, "-") || "attendee"}.png`;
    let res: { blob: Blob; file: File; dataUri: string } | null = null;
    const readyBlob = renderedPosterUri ? dataUriToBlob(renderedPosterUri) : null;
    if (readyBlob) {
      res = { blob: readyBlob, file: new File([readyBlob], fileName, { type: "image/png" }), dataUri: renderedPosterUri };
    } else {
      res = await generatePosterBlob();
    }
    if (!res) {
      toast.error("Poster is still being prepared. Please wait a moment and try again.");
      return null;
    }

    try {
      const objectUrl = URL.createObjectURL(res.blob);
      const downloadLink = document.createElement("a");
      downloadLink.download = fileName;
      downloadLink.href = objectUrl;
      downloadLink.rel = "noopener";
      document.body.appendChild(downloadLink);
      downloadLink.click();
      setTimeout(() => {
        try {
          document.body.removeChild(downloadLink);
          URL.revokeObjectURL(objectUrl);
        } catch (e) {}
      }, 4000);
    } catch (e) {
      console.warn("Direct download failed, showing save view instead:", e);
    }

    const isMobile = typeof navigator !== "undefined" && /Android|iPhone|iPad|iPod|Mobile|FBAN|FBAV|Instagram|WhatsApp/i.test(navigator.userAgent || "");
    if (isMobile) {
      setSaveOverlayUri(res.dataUri);
    } else {
      toast.success(`Poster downloaded (1080×${isPortraitPoster ? 1528 : 1080} PNG). Check your Downloads folder.`);
    }
    return res;
  };

  // Real-Time High-Resolution Live Canvas Preview Generator
  // Ensures Review in Browser and Downloaded 1080x1080 PNG are 100% Mathematically Identical
  useEffect(() => {
    let isCurrent = true;
    const generateLivePreview = async () => {
      try {
        const res = await generatePosterBlob();
        if (res && res.dataUri && isCurrent) {
          setRenderedPosterUri(res.dataUri);
        }
      } catch (err) {
        console.warn("Live preview generator error:", err);
      }
    };
    generateLivePreview();
    return () => {
      isCurrent = false;
    };
  }, [
    themeStyle,
    attendeeName,
    attendeeDesignation,
    attendeeCompany,
    localPhoto,
    primaryColor,
    secondaryColor,
    accentColor,
    footerBg,
    topTagline,
    badgeText,
    eventHeading,
    subHeading,
    // Compared by content: a new array with the same items must not re-render the poster in a loop
    highlightsKey,
    isHrRecallEvent,
    lanyardHeading,
    lanyardSubHeading,
    ctaText,
    dateText,
    venueText,
    contactEmail,
    template.custom_logo_url,
    qrDataUrl,
    posterBackgroundUrl,
  ]);

  // Social Sharing Handlers (Directly opens social media apps/sites without downloading)
  const handleShareWhatsApp = () => {
    const text = `🎉 Excited to announce that I am attending ${attendee.event_title || template.event_heading || "HR RECALL 2K26"} hosted by Executive Talks Media!\n\n📅 Date: ${dateText}\n📍 Venue: ${venueText}\n\nJoin me & 2,000+ HR Leaders:\n${qrTarget}`;
    window.open(`https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`, "_blank");
  };

  const handleShareLinkedIn = () => {
    window.open(`https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(qrTarget)}`, "_blank");
  };

  const handleShareFacebook = () => {
    window.open(`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(qrTarget)}`, "_blank");
  };

  const handleShareX = () => {
    const text = `🎉 Excited to announce that I'm attending ${attendee.event_title || template.event_heading || "HR RECALL 2K26"} by Executive Talks Media! 🚀\n\nJoin me: ${qrTarget}`;
    window.open(`https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}`, "_blank");
  };

  const handleShareInstagram = async () => {
    const caption = `Excited to announce that I'm attending ${attendee.event_title || template.event_heading || "HR RECALL 2K26"} hosted by Executive Talks Media! 🚀\n\n📅 Date: ${dateText}\n📍 Venue: ${venueText}\n\nJoin 2,000+ HR leaders at the summit: ${qrTarget}\n\n#ExecutiveTalks #HRRecall2k26 #Leadership #Summit #Networking #CorporateAwards`;
    try {
      await navigator.clipboard.writeText(caption);
      toast.success("Opening Instagram! Event caption copied to clipboard.", { duration: 3500 });
    } catch {
      toast.success("Opening Instagram!", { duration: 2500 });
    }
    window.open("https://www.instagram.com/", "_blank");
  };

  return (
    <div className={`space-y-4 ${className}`}>
      {/* ============================================================== */}
      {/* 1. VISUAL SQUARE SOCIAL BADGE POSTER (1:1 / 1080x1080 Zero Gaps) */}
      {/* ============================================================== */}
      <div
        id="promotion-badge-container"
        className={`relative w-full ${isPortraitPoster ? "aspect-[1080/1528] max-w-[420px] sm:max-w-[440px]" : "aspect-square max-w-[480px] sm:max-w-[500px]"} mx-auto rounded-2xl shadow-2xl overflow-hidden font-sans select-none border border-slate-300 bg-white flex flex-col items-center justify-center group`}
        style={{
          boxShadow: "0 20px 45px -10px rgba(0,0,0,0.22)",
        }}
      >
        {/* 100% Exact 1080x1080 High-Resolution Canvas Review Image (Guarantees Review and Download are 100% Identical) */}
        {renderedPosterUri ? (
          <img
            src={renderedPosterUri}
            alt="Official Delegate Poster Preview"
            className="w-full h-full object-contain block"
            title="Long-press (mobile) or right-click to save this poster"
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center bg-slate-50 text-slate-500 p-8 space-y-3">
            <RefreshCw className="w-8 h-8 animate-spin text-purple-600" />
            <span className="text-xs font-bold text-slate-600">Rendering 1080×1080 Official Poster...</span>
          </div>
        )}

        {/* Change Photo Overlay Button directly on Card */}
        {allowPhotoUpload && (
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="absolute top-3.5 right-3.5 z-30 px-3 py-1.5 rounded-xl bg-slate-900/85 hover:bg-slate-900 text-white text-[11px] font-bold shadow-lg flex items-center gap-1.5 backdrop-blur-md transition-all cursor-pointer border border-white/20 hover:scale-105 active:scale-95"
            title="Upload your official headshot / photo"
          >
            <Camera className="w-3.5 h-3.5 text-cyan-400" />
            <span>Change Photo</span>
          </button>
        )}

        {/* Legacy Hidden Markup */}
        <div className="hidden">
        {/* ========================================================= */}
        {/* LAYOUT 1: HR RECALL GEOMETRIC CHEVRON (Exact Match)       */}
        {/* ========================================================= */}
        {themeStyle === "hr-recall-emerald" && (
          <div className="relative w-full h-full bg-white flex flex-col justify-between overflow-hidden">
            {/* Top-right Angular Chevron Geometry (Exact Match with Image 2) */}
            <div
              className="absolute top-0 right-0 w-[55%] h-[55%] pointer-events-none z-0"
              style={{
                background: `linear-gradient(135deg, ${primaryColor} 0%, ${primaryColor} 58%, ${secondaryColor} 58%, ${secondaryColor} 100%)`,
                clipPath: "polygon(18% 0, 100% 0, 100% 82%, 48% 45%)",
              }}
            />
            <div
              className="absolute bottom-[9%] right-[10%] w-[25%] h-[18%] pointer-events-none opacity-90 z-0"
              style={{
                background: primaryColor,
                clipPath: "polygon(35% 100%, 100% 15%, 100% 100%)",
              }}
            />

            {/* Main 2-Column Content Grid: Snug, Filled, Zero Dead Space */}
            <div className="relative z-10 px-3.5 sm:px-5 pt-3 pb-1 grid grid-cols-12 gap-2 flex-1 min-h-0 items-center overflow-hidden">
              {/* Left Column: Brand, Attendee & Side-by-Side Action Row */}
              <div className="col-span-7 flex flex-col justify-between h-full pr-1 py-1 space-y-1.5 overflow-hidden">
                {/* 1. Logo */}
                <div className="inline-block self-start">
                  <img
                    src={template.custom_logo_url || executivetalksLogo}
                    alt="Executive Talks"
                    className="h-9 sm:h-12 md:h-14 w-auto object-contain"
                  />
                </div>

                {/* 2. Top Tagline */}
                <div className="space-y-0.5">
                  <h2 className="text-xs sm:text-base font-extrabold text-slate-900 leading-tight tracking-tight uppercase">
                    2,000+ HR PROFESSIONALS
                  </h2>
                  <h2 className="text-sm sm:text-xl md:text-2xl font-black text-[#1E1B4B] leading-none tracking-tight uppercase">
                    ONE BIG GATHERING
                  </h2>
                </div>

                {/* 3. Event Brand Box */}
                <div className="space-y-0.5 border-l-3 border-sky-500 pl-2">
                  <span className="text-[8px] sm:text-[10px] font-black uppercase tracking-wider text-slate-800 block">
                    AWARDS & CONNECT
                  </span>
                  <h3 className="text-sm sm:text-xl font-black text-sky-600 uppercase tracking-tight leading-tight font-display">
                    {eventHeading}
                  </h3>
                  <p className="text-[8px] sm:text-[10.5px] font-bold text-slate-600 tracking-tight">
                    {subHeading}
                  </p>
                </div>

                {/* 4. Attendee Name, Designation, Company */}
                <div className="space-y-0.5 pt-0.5">
                  <h4 className="text-sm sm:text-lg md:text-xl font-black text-slate-900 uppercase font-display leading-tight truncate">
                    {attendeeName}
                  </h4>
                  <p
                    className="text-[10px] sm:text-xs md:text-sm font-bold leading-tight truncate"
                    style={{ color: accentColor || "#E11D48" }}
                  >
                    {attendeeDesignation}
                  </p>
                  <p className="text-[9.5px] sm:text-xs md:text-sm font-black text-[#1E1B4B] uppercase tracking-tight leading-tight truncate">
                    {attendeeCompany}
                  </p>
                </div>

                {/* 5. Bottom Action Area: REGISTER NOW + Bullets on left, QR Code beside it! */}
                <div className="flex items-center gap-2 sm:gap-3 pt-0.5">
                  <div className="space-y-1 shrink-0">
                    <div
                      className="inline-flex items-center justify-center px-3 sm:px-4 py-1 sm:py-1.5 rounded-full text-[8.5px] sm:text-[10.5px] font-black uppercase tracking-wider text-white shadow-xs"
                      style={{ backgroundColor: primaryColor }}
                    >
                      {ctaText}
                    </div>
                    <div className="space-y-0.5 text-[8px] sm:text-[9.5px] font-black text-slate-900">
                      {highlights.slice(0, 4).map((h, i) => (
                        <div key={i} className="flex items-center gap-1.5 leading-tight">
                          <span className="w-1.5 h-1.5 rounded-full bg-slate-900 shrink-0" />
                          <span className="truncate">{h}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* QR Code Scanner */}
                  <a
                    href={qrTarget}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={`Scan or click to open: ${qrTarget}`}
                    className="flex flex-col items-center p-1 rounded-xl bg-white border border-slate-200 shadow-sm hover:border-emerald-500 hover:shadow-md transition-all shrink-0 cursor-pointer"
                  >
                    {qrDataUrl ? (
                      <img
                        src={qrDataUrl}
                        alt="QR Scanner"
                        className="w-16 h-16 sm:w-22 sm:h-22 object-contain"
                      />
                    ) : (
                      <div className="w-16 h-16 sm:w-22 sm:h-22 bg-slate-100 animate-pulse rounded-lg" />
                    )}
                  </a>
                </div>
              </div>

              {/* Right Column: HUGE Circular Photo (Right-Centered!) */}
              <div className="col-span-5 flex flex-col items-center justify-center h-full relative">
                {/* Floating Pill on Top-Left of Circle */}
                <div className="absolute top-[6%] -left-2 sm:-left-3 z-20 bg-white border border-slate-300 shadow-md rounded-full px-2.5 sm:px-3.5 py-0.5 sm:py-1 text-[8px] sm:text-[10px] font-black uppercase tracking-wide text-slate-900 whitespace-nowrap">
                  {badgeText}
                </div>

                {/* HUGE Circular Photo */}
                <div
                  className="relative w-28 h-28 sm:w-40 sm:h-40 md:w-46 md:h-46 rounded-full border-4 sm:border-5 border-[#0F172A] shadow-2xl overflow-hidden bg-slate-900 flex items-center justify-center group shrink-0"
                  style={{
                    boxShadow: "0 15px 35px -5px rgba(0,0,0,0.35)",
                  }}
                >
                  {localPhoto ? (
                    <img
                      src={localPhoto}
                      alt={attendeeName}
                      className="w-full h-full object-cover object-top"
                    />
                  ) : (
                    <div className="flex flex-col items-center justify-center text-white space-y-0.5">
                      <span className="text-3xl sm:text-5xl font-black font-display">
                        {attendeeName.charAt(0) || "E"}
                      </span>
                      <span className="text-[7px] sm:text-[8.5px] text-slate-300 uppercase tracking-widest font-mono">
                        Delegate
                      </span>
                    </div>
                  )}

                  {allowPhotoUpload && (
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="absolute inset-0 bg-slate-950/60 opacity-0 group-hover:opacity-100 flex flex-col items-center justify-center text-white text-[8px] sm:text-[9.5px] font-bold transition-all cursor-pointer backdrop-blur-xs"
                    >
                      <Camera className="w-3.5 h-3.5 mb-0.5 text-cyan-400" />
                      <span>Change Photo</span>
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Bottom Green Footer Strip - Flush to Bottom, 100% Fully Visible */}
            <div
              className="shrink-0 w-full z-20 py-2 sm:py-2.5 px-3.5 sm:px-5 text-white text-[8px] sm:text-[10px] font-semibold flex flex-col justify-center space-y-0.5 shadow-md mt-auto"
              style={{ backgroundColor: footerBg }}
            >
              <p className="text-slate-200 truncate">
                For queries & registration: <span className="text-white font-bold">{contactEmail}</span>
              </p>
              <div className="flex flex-wrap items-center justify-between gap-2 text-white font-bold text-[8px] sm:text-[9.5px]">
                <span className="flex items-center gap-1">
                  <Calendar className="w-3 h-3 text-emerald-300 shrink-0" /> Date: {dateText}
                </span>
                <span className="flex items-center gap-1">
                  <MapPin className="w-3 h-3 text-rose-300 shrink-0" /> {venueText}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* ========================================================= */}
        {/* LAYOUT 2: SPOTLIGHT CENTER (Centered VIP Arc & Halo)       */}
        {/* ========================================================= */}
        {themeStyle === "spotlight-center" && (
          <div className="relative w-full h-full bg-white flex flex-col justify-between overflow-hidden select-none">
            {/* Top Arc Header */}
            <div
              className="py-2.5 sm:py-3 px-4 sm:px-5 text-white flex flex-col items-center text-center space-y-1 shrink-0"
              style={{ backgroundColor: secondaryColor }}
            >
              <div className="bg-white p-1 rounded-xl shadow-md inline-block">
                <img src={template.custom_logo_url || executivetalksLogo} alt="Logo" className="h-8 sm:h-11 w-auto object-contain" />
              </div>
              <h2 className="text-[11px] sm:text-sm font-black uppercase tracking-wide">
                {topTagline}
              </h2>
              <p className="text-[9.5px] sm:text-xs font-extrabold" style={{ color: primaryColor }}>
                {eventHeading}
              </p>
            </div>
            <div className="h-1.5 w-full shrink-0" style={{ backgroundColor: primaryColor }} />

            {/* Centered Photo & Details */}
            <div className="p-2 sm:p-3 flex flex-col items-center text-center space-y-1.5 flex-1 min-h-0 overflow-hidden my-auto">
              <div
                className="relative w-26 h-26 sm:w-34 sm:h-34 md:w-38 md:h-38 rounded-full border-3 sm:border-4 border-white shadow-xl overflow-hidden bg-slate-900 group shrink-0"
                style={{ outline: `3px solid ${primaryColor}` }}
              >
                {localPhoto ? (
                  <img src={localPhoto} alt={attendeeName} className="w-full h-full object-cover" />
                ) : (
                  <div className="flex items-center justify-center h-full text-white text-3xl sm:text-5xl font-black">
                    {attendeeName.charAt(0) || "E"}
                  </div>
                )}
                {allowPhotoUpload && (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="absolute inset-0 bg-slate-950/60 opacity-0 group-hover:opacity-100 flex flex-col items-center justify-center text-white text-[9px] font-bold cursor-pointer"
                  >
                    <Camera className="w-4 h-4 text-cyan-400 mb-0.5" />
                    <span>Change</span>
                  </button>
                )}
              </div>

              {/* Centered Pill */}
              <div
                className="px-3.5 py-0.5 rounded-full text-[8.5px] sm:text-[10px] font-black uppercase text-white shadow-xs shrink-0"
                style={{ backgroundColor: secondaryColor }}
              >
                {badgeText}
              </div>

              <h4 className="text-sm sm:text-xl font-black text-slate-900 uppercase font-display leading-tight truncate max-w-full">
                {attendeeName}
              </h4>
              <p className="text-[10px] sm:text-xs font-bold -mt-0.5 truncate max-w-full" style={{ color: accentColor }}>
                {attendeeDesignation}
              </p>
              <p className="text-[9px] sm:text-[11px] font-black text-slate-600 uppercase truncate max-w-full">
                {attendeeCompany}
              </p>

              {/* Split Highlights & QR Box */}
              <div className="grid grid-cols-2 gap-2 w-full pt-0.5">
                <div className="bg-slate-50 p-2 rounded-xl border border-slate-200 text-left text-[8px] sm:text-[9.5px]">
                  <span className="font-black text-slate-900 block mb-0.5">HIGHLIGHTS</span>
                  {highlights.slice(0, 3).map((h, i) => (
                    <div key={i} className="text-slate-700 font-bold leading-tight truncate">✓ {h}</div>
                  ))}
                </div>

                <div className="bg-slate-50 p-2 rounded-xl border border-slate-200 flex items-center gap-2">
                  {qrDataUrl && <img src={qrDataUrl} alt="QR" className="w-10 h-10 sm:w-13 sm:h-13 object-contain shrink-0" />}
                  <div className="text-left min-w-0">
                    <span className="text-[9px] sm:text-[10px] font-black text-emerald-700 block leading-tight truncate">{ctaText}</span>
                    <span className="text-[7.5px] sm:text-[8px] text-slate-500 block truncate">Scan to check in</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Footer */}
            <div className="shrink-0 w-full py-2 sm:py-2.5 px-4 text-white text-[8px] sm:text-[10px] text-center font-bold mt-auto" style={{ backgroundColor: footerBg }}>
              📅 {dateText}  •  📍 {venueText}  •  ✉️ {contactEmail}
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* LAYOUT 3: EDITORIAL SPLIT (Forbes / Magazine Column)      */}
        {/* ========================================================= */}
        {themeStyle === "editorial-split" && (
          <div className="relative w-full h-full bg-slate-950 p-3 sm:p-4 flex gap-3">
            {/* Left 45% Photo Column */}
            <div className="w-[45%] h-full rounded-2xl overflow-hidden relative bg-slate-900 shadow-md group">
              {localPhoto ? (
                <img src={localPhoto} alt={attendeeName} className="w-full h-full object-cover" />
              ) : (
                <div className="flex items-center justify-center h-full text-white text-4xl font-black">
                  {attendeeName.charAt(0) || "E"}
                </div>
              )}

              {/* Bottom Badge Pill on Photo */}
              <div
                className="absolute bottom-3 inset-x-2 py-1 px-2 rounded-xl text-white text-[8px] sm:text-[9px] font-black uppercase text-center shadow-md"
                style={{ backgroundColor: primaryColor }}
              >
                {badgeText}
              </div>

              {allowPhotoUpload && (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="absolute inset-0 bg-slate-950/60 opacity-0 group-hover:opacity-100 flex flex-col items-center justify-center text-white text-[9px] font-bold cursor-pointer"
                >
                  <Camera className="w-4 h-4 text-cyan-400" />
                  <span>Update</span>
                </button>
              )}
            </div>

            {/* Right 55% Card */}
            <div className="w-[55%] h-full bg-white rounded-2xl p-3 sm:p-4 flex flex-col justify-between">
              <div className="space-y-2">
                <div className="bg-slate-50 p-1 rounded-md inline-block">
                  <img src={template.custom_logo_url || executivetalksLogo} alt="Logo" className="h-6 w-auto" />
                </div>
                <div>
                  <span className="text-[7px] sm:text-[8px] font-black uppercase tracking-wider block" style={{ color: primaryColor }}>
                    OFFICIAL DELEGATE
                  </span>
                  <h3 className="text-[10px] sm:text-xs font-black text-slate-900 uppercase leading-tight">
                    {eventHeading}
                  </h3>
                </div>

                <div>
                  <h4 className="text-xs sm:text-sm font-black text-slate-900 uppercase truncate">
                    {attendeeName}
                  </h4>
                  <p className="text-[9px] sm:text-[10px] font-bold" style={{ color: accentColor }}>
                    {attendeeDesignation}
                  </p>
                  <p className="text-[8px] sm:text-[9px] font-black text-slate-700 uppercase">
                    {attendeeCompany}
                  </p>
                </div>
              </div>

              {/* QR and Bullet Card */}
              <div className="bg-slate-50 p-2 rounded-xl border border-slate-200 flex items-center gap-2">
                {qrDataUrl && <img src={qrDataUrl} alt="QR" className="w-10 h-10 object-contain" />}
                <div className="text-[8px] text-slate-700 font-bold">
                  {highlights.slice(0, 2).map((h, i) => (
                    <div key={i}>• {h}</div>
                  ))}
                </div>
              </div>

              {/* Footer strip in card */}
              <div className="p-2 rounded-xl text-white text-[8px] shrink-0 mt-auto" style={{ backgroundColor: footerBg }}>
                <div className="font-bold truncate">📅 {dateText}</div>
                <div className="font-bold truncate">📍 {venueText}</div>
              </div>
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* LAYOUT 4: PRESTIGE GOLD FRAMED (Luxury Obsidian & Gold)   */}
        {/* ========================================================= */}
        {themeStyle === "prestige-gold-framed" && (
          <div className="relative w-full h-full bg-slate-950 p-3 sm:p-5 flex flex-col justify-between text-white border-4" style={{ borderColor: primaryColor }}>
            {/* Header */}
            <div className="flex items-center justify-between border-b pb-2" style={{ borderColor: `${primaryColor}40` }}>
              <img src={template.custom_logo_url || executivetalksLogo} alt="Logo" className="h-7 w-auto bg-white p-0.5 rounded" />
              <div className="text-right">
                <span className="text-[8px] font-bold uppercase tracking-widest block" style={{ color: primaryColor }}>
                  EXECUTIVE PRESTIGE
                </span>
                <span className="text-[10px] font-black text-white block uppercase">
                  {eventHeading}
                </span>
              </div>
            </div>

            {/* Split Photo & Credentials */}
            <div className="grid grid-cols-12 gap-3 items-center py-1 flex-1 min-h-0 overflow-hidden">
              <div className="col-span-5 flex flex-col items-center">
                <div
                  className="w-22 h-22 sm:w-28 sm:h-28 rounded-xl overflow-hidden relative bg-slate-900 border-2 group shadow-lg shrink-0"
                  style={{ borderColor: primaryColor }}
                >
                  {localPhoto ? (
                    <img src={localPhoto} alt={attendeeName} className="w-full h-full object-cover" />
                  ) : (
                    <div className="flex items-center justify-center h-full text-white text-3xl font-black">
                      {attendeeName.charAt(0) || "E"}
                    </div>
                  )}
                  {allowPhotoUpload && (
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="absolute inset-0 bg-slate-950/60 opacity-0 group-hover:opacity-100 flex flex-col items-center justify-center text-white text-[9px] font-bold cursor-pointer"
                    >
                      <Camera className="w-4 h-4 text-amber-400" />
                      <span>Change</span>
                    </button>
                  )}
                </div>

                <div
                  className="mt-1.5 px-3 py-0.5 rounded-full text-[8px] sm:text-[9px] font-black uppercase text-slate-950 shrink-0"
                  style={{ backgroundColor: primaryColor }}
                >
                  {badgeText}
                </div>
              </div>

              <div className="col-span-7 space-y-1">
                <h4 className="text-xs sm:text-base font-black text-white uppercase truncate">
                  {attendeeName}
                </h4>
                <p className="text-[9px] sm:text-xs font-bold truncate" style={{ color: accentColor }}>
                  {attendeeDesignation}
                </p>
                <p className="text-[8px] sm:text-[10px] font-black text-slate-400 uppercase truncate">
                  {attendeeCompany}
                </p>

                <div className="pt-1.5 text-[8px] sm:text-[9px] text-slate-300 space-y-0.5">
                  {highlights.slice(0, 3).map((h, i) => (
                    <div key={i} className="flex items-center gap-1">
                      <span style={{ color: primaryColor }}>✦</span>
                      <span className="truncate">{h}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Bottom QR and Gold Footer */}
            <div className="flex items-center justify-between border-t pt-2 shrink-0 mt-auto" style={{ borderColor: `${primaryColor}40` }}>
              <div className="flex items-center gap-2">
                {qrDataUrl && <img src={qrDataUrl} alt="QR" className="w-10 h-10 bg-white p-0.5 rounded" />}
                <div className="text-[8px]">
                  <span className="font-black block" style={{ color: primaryColor }}>{ctaText}</span>
                  <span className="text-slate-400">Official Pass</span>
                </div>
              </div>

              <div className="text-right text-[8px] text-slate-300 font-bold">
                <div>📅 {dateText}</div>
                <div>📍 {venueText}</div>
              </div>
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* LAYOUT 5: CYBER TECH CONCLAVE (Electric Cyan Cyber Mesh)   */}
        {/* ========================================================= */}
        {themeStyle === "cyber-tech-conclave" && (
          <div className="relative w-full h-full bg-slate-950 p-4 flex flex-col justify-between text-white border-2" style={{ borderColor: `${primaryColor}60` }}>
            <div className="flex items-center justify-between">
              <img src={template.custom_logo_url || executivetalksLogo} alt="Logo" className="h-6 w-auto bg-white p-0.5 rounded" />
              <div className="px-2 py-0.5 rounded-md text-[8px] font-mono font-bold text-black uppercase" style={{ backgroundColor: primaryColor }}>
                [ CREDENTIAL ]
              </div>
            </div>

            <div className="space-y-0.5 pt-1">
              <span className="text-[8px] font-mono text-cyan-400 uppercase tracking-widest block">
                &gt; {topTagline}
              </span>
              <h3 className="text-xs sm:text-base font-black text-white uppercase font-display">
                {eventHeading}
              </h3>
            </div>

            <div className="grid grid-cols-12 gap-2 sm:gap-3 items-center py-1 flex-1 min-h-0 overflow-hidden">
              <div className="col-span-7 space-y-1">
                <h4 className="text-xs sm:text-sm font-black text-white uppercase">
                  {attendeeName}
                </h4>
                <p className="text-[9px] sm:text-[10px] font-mono font-bold" style={{ color: accentColor }}>
                  {attendeeDesignation}
                </p>
                <p className="text-[8px] sm:text-[9px] font-black text-slate-400 uppercase">
                  {attendeeCompany}
                </p>

                <div className="pt-1 flex flex-wrap gap-1">
                  {highlights.slice(0, 3).map((h, i) => (
                    <span key={i} className="px-1.5 py-0.5 rounded-sm bg-cyan-950/60 border border-cyan-500/40 text-[7px] text-cyan-300 font-mono">
                      #{h.replace(/\s+/g, "")}
                    </span>
                  ))}
                </div>
              </div>

              <div className="col-span-5 flex flex-col items-center">
                <div
                  className="w-22 h-22 sm:w-28 sm:h-28 rounded-full overflow-hidden relative bg-slate-900 border-2 group shadow-xl shrink-0"
                  style={{ borderColor: primaryColor }}
                >
                  {localPhoto ? (
                    <img src={localPhoto} alt={attendeeName} className="w-full h-full object-cover" />
                  ) : (
                    <div className="flex items-center justify-center h-full text-white text-3xl font-black">
                      {attendeeName.charAt(0) || "E"}
                    </div>
                  )}
                  {allowPhotoUpload && (
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="absolute inset-0 bg-slate-950/60 opacity-0 group-hover:opacity-100 flex flex-col items-center justify-center text-white text-[8px] font-bold cursor-pointer"
                    >
                      <Camera className="w-3.5 h-3.5 text-cyan-400" />
                      <span>Change</span>
                    </button>
                  )}
                </div>

                <div className="mt-1 px-2.5 py-0.5 rounded-sm bg-cyan-500 text-black text-[8px] font-mono font-black uppercase">
                  {badgeText}
                </div>
              </div>
            </div>

            {/* Bottom Cyber Bar */}
            <div className="p-2 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-between text-[8px] font-mono shrink-0 mt-auto">
              <div className="flex items-center gap-2">
                {qrDataUrl && <img src={qrDataUrl} alt="QR" className="w-8 h-8 bg-white p-0.5 rounded" />}
                <div>
                  <span className="text-cyan-400 font-bold block">{ctaText}</span>
                  <span className="text-slate-400">{dateText}</span>
                </div>
              </div>
              <div className="text-right text-slate-400">
                <div>📍 {venueText}</div>
                <div>✉️ {contactEmail}</div>
              </div>
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* LAYOUT 6: HR RECALL PURPLE ORBIT (Image 1 Exact Match)    */}
        {/* ========================================================= */}
        {themeStyle === "hr-recall-purple" && (
          <div className="relative w-full h-full bg-white flex flex-col justify-between overflow-hidden text-slate-900 select-none">
            {/* Unified 2-Column Edge-to-Edge Grid (Zero Gap, Snug, Perfectly Distributed) */}
            <div className="px-3.5 sm:px-5 pt-3 sm:pt-4 pb-2 grid grid-cols-12 gap-3 flex-1 min-h-0 items-stretch overflow-hidden">
              {/* Left Column: Headlines, Pill Badge, Awards & Connect Box, Register Now, QR & Bullets */}
              <div className="col-span-7 flex flex-col justify-between h-full pr-1 space-y-1.5 overflow-hidden">
                {/* 1. Top Headlines */}
                <div className="space-y-0.5">
                  <h2
                    className="text-xs sm:text-base md:text-lg font-black tracking-tight leading-none uppercase font-display"
                    style={{ color: primaryColor || "#200E4B" }}
                  >
                    ONE BIG GATHERING
                  </h2>
                  <p className="text-[10px] sm:text-xs md:text-sm font-extrabold text-slate-900 tracking-tight leading-tight mt-0.5">
                    2,000+ HR PROFESSIONALS
                  </p>
                  <div className="pt-0.5">
                    <span
                      className="inline-block px-3 sm:px-4 py-0.5 sm:py-1 rounded-md text-white font-black text-[8.5px] sm:text-[10px] shadow-xs uppercase tracking-wide leading-none"
                      style={{ backgroundColor: secondaryColor || "#0D6EFD" }}
                    >
                      I'm Attending
                    </span>
                  </div>
                </div>

                {/* 2. Awards & Connect Box */}
                <div className="space-y-0.5">
                  <span className="text-[7.5px] sm:text-[9px] font-black uppercase tracking-wider text-slate-800 block">
                    AWARDS & CONNECT
                  </span>
                  <div className="border-2 border-sky-500 rounded-lg p-1 sm:p-1.5 bg-white shadow-xs inline-block">
                    <div className="text-xs sm:text-base md:text-lg font-black leading-none font-display flex items-baseline gap-1">
                      <span className="text-sky-500 font-black">HR </span>
                      <span className="text-[#0A1931] font-black">RECALL </span>
                      <span className="text-sky-500 text-[10px] sm:text-sm font-black">2K26</span>
                    </div>
                  </div>
                  <p className="text-[7px] sm:text-[8.5px] md:text-[9.5px] font-bold text-slate-700">
                    Remembering 2026. <span className="text-sky-600 font-black">Calling 2027</span>
                  </p>
                </div>

                {/* 3. Register Now + QR Code + Bullets */}
                <div className="space-y-1 pt-0.5">
                  <div
                    className="inline-block px-3 sm:px-4 py-0.5 sm:py-1 rounded-full text-[7.5px] sm:text-[9px] font-black uppercase text-white shadow-xs"
                    style={{ backgroundColor: secondaryColor || "#0D6EFD" }}
                  >
                    REGISTER NOW
                  </div>
                  <div className="flex items-center gap-2 sm:gap-2.5">
                    {qrDataUrl && (
                      <img
                        src={qrDataUrl}
                        alt="QR Code"
                        className="w-12 h-12 sm:w-16 sm:h-16 md:w-18 md:h-18 object-contain border border-slate-300 rounded-lg p-0.5 bg-white shrink-0 shadow-xs"
                      />
                    )}
                    <div className="text-[7px] sm:text-[8.5px] md:text-[9.5px] font-bold italic text-[#1E1B4B] space-y-0.5 leading-tight">
                      {(highlights.length > 0 ? highlights.slice(0, 4) : ["2000+ HR Pros", "50+ Speakers", "Awards", "Networking"]).map((h, i) => (
                        <div key={i} className="flex items-center gap-1">
                          <span className="w-1 h-1 rounded-full bg-slate-900 shrink-0" />
                          <span className="truncate">{h}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              {/* Right Column: Company Logo at Top Right, Orbit Avatar in Center, Attendee Details below */}
              <div className="col-span-5 flex flex-col justify-between items-center text-center h-full pl-0.5">
                {/* Company Logo at Top Right */}
                <div className="w-full flex justify-end">
                  <img
                    src={template.custom_logo_url || executivetalksLogo}
                    alt="Executive Talks"
                    className="h-8 sm:h-11 md:h-13 w-auto object-contain"
                  />
                </div>

                {/* Purple Collar Orbit Avatar (Collar with Orbit & Red Wedges ALWAYS Visible Around Photo) */}
                <div className="relative my-auto flex items-center justify-center">
                  <div
                    className="relative p-2 sm:p-2.5 md:p-3 rounded-full shadow-2xl flex items-center justify-center shrink-0"
                    style={{ backgroundColor: primaryColor || "#28107A" }}
                  >
                    {/* Dashed white orbit ring overlay */}
                    <div className="absolute inset-1 sm:inset-1.5 rounded-full border border-dashed border-white/95 pointer-events-none z-10" />

                    {/* Red wedge decorative indicators on the collar */}
                    <div className="absolute -top-0.5 right-2 w-3 h-3 sm:w-4 sm:h-4 bg-red-500 [clip-path:polygon(50%_0%,0%_100%,100%_100%)] rotate-45 pointer-events-none z-10" />
                    <div className="absolute -bottom-0.5 left-2 w-3 h-3 sm:w-4 sm:h-4 bg-red-500 [clip-path:polygon(50%_0%,0%_100%,100%_100%)] -rotate-135 pointer-events-none z-10" />

                    {/* Inner Photo Container */}
                    <div className="relative w-20 h-20 sm:w-28 sm:h-28 md:w-34 md:h-34 rounded-full overflow-hidden bg-slate-800 flex items-center justify-center group shrink-0">
                      {localPhoto ? (
                        <img
                          src={localPhoto}
                          alt={attendeeName}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-white text-2xl sm:text-4xl font-black">
                          {attendeeName.charAt(0) || "M"}
                        </div>
                      )}

                      {allowPhotoUpload && (
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="absolute inset-0 bg-slate-950/60 opacity-0 group-hover:opacity-100 flex flex-col items-center justify-center text-white text-[8px] sm:text-[9.5px] font-bold cursor-pointer transition-opacity z-20"
                        >
                          <Camera className="w-3.5 h-3.5 text-cyan-400 mb-0.5" />
                          <span>Change</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Attendee Info below photo */}
                <div className="w-full space-y-0.5 px-0.5 text-center">
                  <h4 className="text-xs sm:text-base md:text-lg font-black text-[#1B4332] truncate uppercase leading-tight font-display tracking-tight">
                    {attendeeName}
                  </h4>
                  <p className="text-[8.5px] sm:text-[10px] md:text-xs font-bold text-slate-800 truncate leading-tight">
                    {attendeeDesignation}
                  </p>
                  <p className="text-[8px] sm:text-[9.5px] md:text-xs font-black text-[#2563EB] uppercase truncate leading-tight">
                    {attendeeCompany}
                  </p>
                </div>
              </div>
            </div>

            {/* Bottom Purple Strip - 100% Flush & Fully Visible (Never Cropped) */}
            <div
              className="shrink-0 w-full z-20 py-2 sm:py-2.5 px-4 sm:px-6 text-white text-[7.5px] sm:text-[9.5px] md:text-[10px] font-semibold flex flex-col justify-center space-y-0.5 shadow-md mt-auto"
              style={{ backgroundColor: footerBg || "#28107A" }}
            >
              <p className="text-slate-200 truncate">
                For queries & registration: <span className="text-white font-bold">{contactEmail}</span>
              </p>
              <div className="flex flex-wrap items-center justify-between gap-2 text-white font-bold text-[8px] sm:text-[9.5px]">
                <span>Date: {dateText}</span>
                <span className="flex items-center gap-1">
                  <MapPin className="w-3 h-3 text-red-400 shrink-0 inline" /> {venueText}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* LAYOUT 7: DARK RUBY SPOTLIGHT (Image 2 Exact Match)       */}
        {/* ========================================================= */}
        {themeStyle === "dark-ruby-spotlight" && (
          <div
            className="relative w-full h-full bg-black flex flex-col justify-between overflow-hidden text-white select-none"
            style={{
              background: "radial-gradient(circle at 95% 15%, #C52222 0%, #8B1010 25%, #450A0A 50%, #180305 75%, #000000 100%)",
            }}
          >
            {/* Top-Left Logo Card */}
            <div className="p-4 sm:p-6 flex items-start justify-between">
              <div className="bg-white rounded-xl sm:rounded-2xl p-2 sm:p-3 shadow-2xl inline-block">
                <img
                  src={template.custom_logo_url || executivetalksLogo}
                  alt="Executive Talks"
                  className="h-9 sm:h-13 w-auto object-contain"
                />
              </div>
            </div>

            {/* Center Profile Avatar with Glowing Ruby Rim */}
            <div className="flex flex-col items-center text-center px-4 my-auto flex-1 min-h-0 overflow-hidden">
              <div className="relative group shrink-0">
                <div
                  className="relative w-32 h-32 sm:w-44 sm:h-44 md:w-48 md:h-48 rounded-full overflow-hidden bg-slate-900 border-3 border-red-500/90 shadow-[0_0_45px_rgba(239,68,68,0.8)] flex items-center justify-center transition-transform duration-300 group-hover:scale-105 shrink-0"
                >
                  {localPhoto ? (
                    <img
                      src={localPhoto}
                      alt={attendeeName}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full bg-slate-800 flex items-center justify-center text-white text-4xl sm:text-6xl font-black">
                      {attendeeName.charAt(0) || "B"}
                    </div>
                  )}

                  {allowPhotoUpload && (
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="absolute inset-0 bg-slate-950/60 opacity-0 group-hover:opacity-100 flex flex-col items-center justify-center text-white text-[10px] font-bold cursor-pointer rounded-full transition-opacity"
                    >
                      <Camera className="w-5 h-5 text-red-400 mb-0.5" />
                      <span>Change</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Bold Name */}
              <h3 className="mt-4 text-xl sm:text-3xl md:text-4xl font-black text-white tracking-tight uppercase font-display drop-shadow-xl">
                {attendeeName}
              </h3>

              {/* Dark Ruby Pill Capsule Badge */}
              <div className="mt-2.5 inline-block px-6 sm:px-8 py-1.5 sm:py-2 rounded-full bg-[#180305]/95 border border-red-800/80 text-red-400 font-bold text-xs sm:text-base tracking-wide shadow-inner">
                {attendeeDesignation}
                {attendeeCompany && attendeeCompany !== "Organization" && attendeeCompany !== "Executive Talks" && (
                  <span className="text-slate-300 font-normal"> • {attendeeCompany}</span>
                )}
              </div>
            </div>

            {/* Subtle bottom padding */}
            <div className="h-6" />
          </div>
        )}

        {/* ========================================================= */}
        {/* LAYOUT 8: VIP LANYARD PASS (3rd Image Model)              */}
        {/* ========================================================= */}
        {themeStyle === "vip-lanyard-pass" && (
          <div className="relative w-full h-full bg-[#0C071E] flex flex-col justify-between overflow-hidden text-white select-none p-3 sm:p-5">
            {/* Top Lanyard Clip graphic */}
            <div className="flex flex-col items-center">
              <div className="w-8 h-3 rounded-full bg-[#D97706] border-2 border-[#FEF08A] shadow-md" />
            </div>

            {/* Floating Badge Card Container */}
            <div className="relative bg-white rounded-2xl sm:rounded-3xl shadow-2xl overflow-hidden flex flex-col flex-1 my-1 border border-purple-500/30 text-slate-900">
              {/* Top Violet Wave Banner */}
              <div className="bg-gradient-to-r from-purple-950 via-purple-900 to-purple-700 p-3 sm:p-4 text-white relative">
                <div className="flex items-center justify-between gap-2">
                  <div className="bg-white rounded-lg px-2.5 py-1">
                    <img src={executivetalksLogo} alt="Logo" className="h-4 sm:h-6 w-auto object-contain" />
                  </div>
                  <div className="bg-purple-950/80 border border-purple-400/40 rounded-lg px-2 py-0.5 text-[9px] sm:text-[11px] font-bold">
                    <div>📅 {dateText}</div>
                    <div>📍 {venueText}</div>
                  </div>
                </div>

                <div className="mt-2 text-left">
                  <h4 className="text-sm sm:text-lg font-black tracking-tight text-white leading-tight">
                    I am attending
                  </h4>
                  <div className="h-1 w-12 bg-purple-400 rounded-full mt-0.5" />
                </div>

                {/* White Event Box */}
                <div className="mt-2 bg-white rounded-xl p-2 text-center shadow-md border border-slate-200">
                  <span className="text-[9px] font-black uppercase text-slate-800 tracking-wider block">
                    AWARDS & CONNECT
                  </span>
                  <div className="inline-block border-2 border-blue-600 rounded-md px-3 py-0.5 mt-0.5 text-xs sm:text-base font-black">
                    <span className="text-blue-600">HR </span>
                    <span className="text-slate-900">RECALL </span>
                    <span className="text-sky-600">2K26</span>
                  </div>
                  <span className="text-[8px] sm:text-[10px] text-slate-700 font-bold block mt-0.5">
                    Remembering 2026. Calling 2027
                  </span>
                </div>
              </div>

              {/* Bottom White Profile Area */}
              <div className="p-3 sm:p-4 flex-1 flex flex-col justify-between bg-white">
                <div className="flex items-center gap-3">
                  <div className="w-16 h-20 sm:w-20 sm:h-24 rounded-xl border-3 border-purple-600 overflow-hidden shrink-0 shadow-md bg-purple-900">
                    {localPhoto ? (
                      <img src={localPhoto} alt={attendeeName} className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-white font-bold text-xl">
                        {attendeeName.charAt(0) || "A"}
                      </div>
                    )}
                  </div>
                  <div className="text-left space-y-0.5 min-w-0">
                    <h3 className="text-xs sm:text-base font-black text-slate-900 truncate">
                      {attendeeName}
                    </h3>
                    <p className="text-[10px] sm:text-xs font-bold text-purple-700 truncate">
                      {attendeeDesignation}
                    </p>
                    <p className="text-[10px] sm:text-xs font-black text-slate-900 truncate">
                      {attendeeCompany}
                    </p>
                  </div>
                </div>

                <div className="text-left pt-2">
                  <span className="text-[10px] sm:text-xs font-black text-purple-950">
                    #ETMBI{cleanEventSlug.toUpperCase().replace(/[^A-Z0-9]/g, "")}
                  </span>
                </div>
              </div>
            </div>

            {/* Bottom mini actions strip */}
            <div className="flex items-center justify-between text-[8px] sm:text-[10px] text-white pt-1">
              <span className="bg-purple-950 px-2 py-0.5 rounded font-bold">REGISTER NOW</span>
              <span className="text-purple-300 font-bold">{contactEmail}</span>
              <span className="bg-purple-950 px-2 py-0.5 rounded font-bold">FOLLOW US</span>
            </div>
          </div>
        )}
        </div>

        {/* Hidden File Input for live photo changes */}
        <input
          type="file"
          ref={fileInputRef}
          onChange={handlePhotoSelect}
          accept="image/*"
          className="hidden"
        />
      </div>

      {/* ============================================================== */}
      {/* 2. ACTION CONTROLS: DIRECT SOCIAL SHARING & 1080x1350 DOWNLOAD */}
      {/* ============================================================== */}
      {!hideActionButtons && (
        <div className="flex flex-col gap-3 pt-2">
          {/* Header Row: Social Share Title & Photo Action */}
          <div className="flex items-center justify-between">
            <span className="text-xs font-black uppercase text-slate-700 tracking-wider flex items-center gap-1.5">
              <Share2 className="w-3.5 h-3.5 text-cyan-600" />
              <span>Direct Social Share & Poster Actions:</span>
            </span>
            {allowPhotoUpload && (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="text-[11px] font-bold text-cyan-700 hover:text-cyan-800 flex items-center gap-1 cursor-pointer bg-cyan-50 hover:bg-cyan-100 px-2.5 py-1 rounded-lg border border-cyan-200 transition-all"
              >
                <Upload className="w-3 h-3 text-cyan-600" />
                <span>{localPhoto ? "Replace My Photo" : "Upload My Photo"}</span>
              </button>
            )}
          </div>

          {/* Social Share Buttons: WhatsApp, Instagram, Facebook, LinkedIn, X */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            {/* 1. WhatsApp */}
            <button
              type="button"
              onClick={handleShareWhatsApp}
              className="py-2.5 px-3 rounded-xl bg-[#25D366] hover:bg-[#20bd5a] text-white text-xs font-black flex items-center justify-center gap-1.5 shadow-sm transition-all cursor-pointer"
              title="Share directly to WhatsApp"
            >
              <MessageCircle className="w-4 h-4" />
              <span>WhatsApp</span>
            </button>

            {/* 2. Instagram */}
            <button
              type="button"
              onClick={handleShareInstagram}
              className="py-2.5 px-3 rounded-xl bg-gradient-to-r from-[#833AB4] via-[#FD1D1D] to-[#F77737] hover:opacity-95 text-white text-xs font-black flex items-center justify-center gap-1.5 shadow-sm transition-all cursor-pointer"
              title="Share to Instagram"
            >
              <Instagram className="w-4 h-4" />
              <span>Instagram</span>
            </button>

            {/* 3. Facebook */}
            <button
              type="button"
              onClick={handleShareFacebook}
              className="py-2.5 px-3 rounded-xl bg-[#1877F2] hover:bg-[#156cdb] text-white text-xs font-black flex items-center justify-center gap-1.5 shadow-sm transition-all cursor-pointer"
              title="Share directly to Facebook"
            >
              <Facebook className="w-4 h-4" />
              <span>Facebook</span>
            </button>

            {/* 4. LinkedIn */}
            <button
              type="button"
              onClick={handleShareLinkedIn}
              className="py-2.5 px-3 rounded-xl bg-[#0A66C2] hover:bg-[#084e96] text-white text-xs font-black flex items-center justify-center gap-1.5 shadow-sm transition-all cursor-pointer"
              title="Share directly to LinkedIn"
            >
              <Linkedin className="w-3.5 h-3.5" />
              <span>LinkedIn</span>
            </button>

            {/* 5. X (Twitter) */}
            <button
              type="button"
              onClick={handleShareX}
              className="py-2.5 px-3 rounded-xl bg-black hover:bg-slate-800 text-white text-xs font-black flex items-center justify-center gap-1.5 shadow-sm transition-all cursor-pointer col-span-2 sm:col-span-1"
              title="Share directly to X (Twitter)"
            >
              <span className="font-mono text-sm leading-none font-bold">𝕏</span>
              <span>X Post</span>
            </button>
          </div>

          {/* Universal High-Resolution 1080x1080 Square PNG Download Button */}
          <button
            type="button"
            onClick={handleDownloadImage}
            disabled={!renderedPosterUri && exporting}
            className="w-full py-3.5 px-5 rounded-2xl bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900 hover:from-slate-800 hover:to-slate-700 text-white text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg hover:shadow-xl transition-all cursor-pointer disabled:opacity-50 border border-slate-700"
          >
            {!renderedPosterUri && exporting ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin text-cyan-400" />
                <span>Preparing your poster...</span>
              </>
            ) : (
              <>
                <Download className="w-4 h-4 text-cyan-400" />
                <span>Download My Poster (PNG)</span>
              </>
            )}
          </button>
          <p className="text-[11px] text-center text-slate-500 -mt-1">
            On a phone, if the download does not start: long-press the poster and choose <strong>"Save image"</strong> / <strong>"Add to Photos"</strong>.
          </p>
        </div>
      )}

      {/* Full-screen poster for phones: long-press to save (works in Gmail / WhatsApp / Instagram in-app browsers) */}
      {saveOverlayUri && (
        <div
          className="fixed inset-0 z-[9999] bg-black/90 flex flex-col items-center justify-center p-4 gap-3"
          role="dialog"
          aria-modal="true"
          onClick={() => setSaveOverlayUri("")}
        >
          <p className="text-white text-sm font-bold text-center max-w-sm">
            Long-press the poster and tap <span className="text-cyan-300">"Save image"</span> / <span className="text-cyan-300">"Add to Photos"</span>
          </p>
          <img
            src={saveOverlayUri}
            alt="Your event poster"
            className="max-h-[78vh] max-w-full rounded-xl shadow-2xl"
            style={{ WebkitTouchCallout: "default" } as React.CSSProperties}
            onClick={(e) => e.stopPropagation()}
          />
          <button
            type="button"
            onClick={() => setSaveOverlayUri("")}
            className="px-5 py-2 rounded-xl bg-white text-slate-900 text-xs font-black cursor-pointer"
          >
            Close
          </button>
        </div>
      )}
    </div>
  );
}
