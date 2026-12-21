import { addMonths, format, isAfter, isMatch, isValid, parseISO } from 'date-fns';
import * as z from 'zod/mini';
import { slugSchema } from './address.ts';
import { LANGS, type Lang } from './i18n.ts';
import { MAX_MEDIA_BYTES, MEDIA_TYPES, mediaKeySchema } from './siteMedia.ts';
import { DEFAULT_FONT, DEFAULT_PALETTE, FONTS, PALETTES } from './theme.ts';

/**
 * Every rule about Site settings (see GLOSSARY.md). Free of server imports,
 * so the editor runs the same parse in the browser that the server runs on
 * every write. Routes pass the raw request body and never touch the schema.
 */

export type SiteSettingsErrorCode =
  | 'required'
  | 'invalidType'
  | 'invalidFormat'
  | 'invalidOption'
  | 'invalidDate'
  | 'tooLong'
  | 'outOfRange'
  | 'inFuture'
  | 'unknownField'
  | 'slugTaken'
  | 'slugReserved';

/** Where a field sits in Site settings or a request's body, dot-separated: `birth.details.weightGrams`, `milestones.2.label.it`. */
export const settingsPathSchema = z.string().brand<'SettingsPath'>();
export type SettingsPath = z.output<typeof settingsPathSchema>;
export function isSettingsPath(value: unknown): value is SettingsPath {
  return settingsPathSchema.safeParse(value).success;
}
export function settingsPath(path: string): SettingsPath {
  return settingsPathSchema.parse(path);
}

/** One rejected field, and why: errorText.ts turns it into words and says where a form shows it. */
export interface SiteSettingsError {
  path: SettingsPath;
  code: SiteSettingsErrorCode;
  params?: { min?: number | string; max?: number | string };
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; errors: SiteSettingsError[] };

const DAY_FORMAT = 'yyyy-MM-dd';
const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
const DUE_DATE_WINDOW_MONTHS = 10;

/** The regexes pin the exact shape; date-fns rejects days that do not exist, such as 2027-02-30. */
function isCalendarDate(value: string): boolean {
  return CALENDAR_DATE.test(value) && isMatch(value, DAY_FORMAT);
}

function isIsoDatetime(value: string): boolean {
  return ISO_DATETIME.test(value) && isValid(parseISO(value));
}

/** Any IANA name `Intl` knows, aliases included: browsers report some zones by an older alias (Europe/Kiev). */
function isKnownTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return value !== '';
  } catch {
    return false;
  }
}

/**
 * A string that must be filled in and follow `rule`. An empty one is a
 * missing one, reported as `required` and not also as breaking the rule.
 * Never `abort: true` instead: an aborted parse skips the label check on
 * siteSettingsSchema, and a save would hide the missing labels.
 */
function requiredString(rule: (value: string) => boolean, code: SiteSettingsErrorCode) {
  return z.string().check(
    z.minLength(1),
    z.refine((value) => value === '' || rule(value), { params: { code } })
  );
}

/** A day on the calendar, `yyyy-MM-dd`, with no time or zone: a Due date or a Milestone's date. */
export const calendarDaySchema = requiredString(isCalendarDate, 'invalidDate').brand<'CalendarDay'>();
export type CalendarDay = z.output<typeof calendarDaySchema>;
export function isCalendarDay(value: unknown): value is CalendarDay {
  return calendarDaySchema.safeParse(value).success;
}

/** An instant as ISO 8601 with its offset, such as the Birth's time. */
export const isoDateTimeSchema = requiredString(isIsoDatetime, 'invalidDate').brand<'IsoDateTime'>();
export type IsoDateTime = z.output<typeof isoDateTimeSchema>;
export function isIsoDateTime(value: unknown): value is IsoDateTime {
  return isoDateTimeSchema.safeParse(value).success;
}

/** An IANA time zone name, which a Site tells its times in. */
export const timeZoneSchema = z
  .string()
  .check(z.refine(isKnownTimeZone, { params: { code: 'invalidOption' } }))
  .brand<'TimeZone'>();
export type TimeZone = z.output<typeof timeZoneSchema>;
export function isTimeZone(value: unknown): value is TimeZone {
  return timeZoneSchema.safeParse(value).success;
}

/** A weight in whole grams, such as the baby's at birth. Its range is the Birth details' rule, not the unit's. */
export const gramsSchema = z.int().brand<'Grams'>();
export type Grams = z.output<typeof gramsSchema>;

/** A length in centimetres, such as the baby's at birth. Its range is the Birth details' rule, not the unit's. */
export const centimetresSchema = z.number().brand<'Centimetres'>();
export type Centimetres = z.output<typeof centimetresSchema>;

const lang = z.enum(LANGS as readonly Lang[] as [Lang, ...Lang[]]);

/**
 * One text per Language, like a Milestone's label. A text in a Language the
 * Site no longer speaks is kept, so ticking the Language again brings it back.
 */
const textPerLanguage = (max: number) => z.partialRecord(lang, z.string().check(z.trim(), z.maxLength(max)));

/** Exactly one emoji, skin tone and joined sequences included. */
// biome-ignore lint/complexity/useRegexLiterals: TypeScript refuses a literal `v` flag below an ES2024 target.
const ONE_EMOJI = new RegExp('^\\p{RGI_Emoji}$', 'v');
export const emojiSchema = requiredString((value) => ONE_EMOJI.test(value), 'invalidFormat').brand<'Emoji'>();
export type Emoji = z.output<typeof emojiSchema>;
export function isEmoji(value: unknown): value is Emoji {
  return emojiSchema.safeParse(value).success;
}

/** What a new Milestone starts with, until the Owner picks its own emoji. */
// unslop-anything-ignore sparkle-icon: an emoji the Owner replaces, not an AI marker.
export const DEFAULT_MILESTONE_EMOJI = emojiSchema.parse('✨');

/** What the Site icon starts with when the Owner swaps the loading baby for an emoji. */
export const DEFAULT_SITE_ICON_EMOJI = emojiSchema.parse('🐣');

/** A Milestone's Place: its street address, the same in every Language, and the point it stands for (see place.ts). */
const placeSchema = z.strictObject({
  address: z.string().check(z.trim(), z.minLength(1), z.maxLength(200)),
  lat: z.number().check(z.minimum(-90), z.maximum(90)),
  lon: z.number().check(z.minimum(-180), z.maximum(180)),
});

const birthMedia = z.nullable(
  z.strictObject({
    key: mediaKeySchema,
    url: z.url().check(z.refine((url) => url.startsWith('https://'))),
    name: z.optional(z.string().check(z.maxLength(255))),
    type: z.optional(z.enum(MEDIA_TYPES)),
    size: z.optional(z.int().check(z.minimum(1), z.maximum(MAX_MEDIA_BYTES))),
  })
);

const birthSchema = z.discriminatedUnion('born', [
  z.strictObject({ born: z.literal(false), details: z.null() }),
  z.strictObject({
    born: z.literal(true),
    details: z.strictObject({
      datetime: isoDateTimeSchema,
      weightGrams: z.nullable(gramsSchema.check(z.minimum(300), z.maximum(8000))),
      lengthCm: z.nullable(centimetresSchema.check(z.minimum(20), z.maximum(70))),
      // Optional, so only the Languages that have one.
      message: textPerLanguage(1000),
      photo: z.optional(birthMedia),
    }),
  }),
]);

const siteSettingsSchema = z
  .strictObject({
    babyName: z.string().check(z.trim(), z.maxLength(60)),
    sex: z.enum(['female', 'male', 'unknown']),
    dueDate: z.nullable(calendarDaySchema),
    birth: birthSchema,
    milestones: z
      .array(
        z.strictObject({
          emoji: emojiSchema,
          label: textPerLanguage(80),
          date: calendarDaySchema,
          place: z.optional(placeSchema),
          /** The Birth milestone, which announcing the birth adds and going back to the Countdown removes. */
          kind: z.optional(z.literal('birth')),
        })
      )
      .check(z.maxLength(50)),
    /** The Languages the Public page speaks, in any order: pages list them in the Platform's (see inPlatformOrder). */
    languages: z.array(lang).check(
      z.minLength(1),
      z.refine((langs) => new Set(langs).size === langs.length, { params: { code: 'invalidOption' } })
    ),
    timezone: timeZoneSchema,
    theme: z.strictObject({
      palette: z.enum(PALETTES.map((p) => p.id) as [string, ...string[]]),
      font: z.enum(FONTS.map((f) => f.id) as [string, ...string[]]),
    }),
    privacy: z.strictObject({ showName: z.boolean(), showSex: z.boolean() }),
    /** The Owner's line in the Public page's header, one per language that has one, kept for a language the Site no longer speaks. */
    pageName: textPerLanguage(60),
    /** The Site icon: one emoji drawn on the Palette's background, or null for the Platform's loading baby. */
    icon: z.nullable(emojiSchema),
    /** The Birth video: picked at any time, so the Owner is ready, and played on the Public page once the baby is born. */
    birthVideo: birthMedia,
  })
  .check(
    z.superRefine(
      (settings, ctx) => {
        settings.milestones.forEach((milestone, i) => {
          for (const missing of missingLanguages(milestone.label, settings.languages)) {
            ctx.addIssue({ code: 'custom', path: ['milestones', i, 'label', missing], params: { code: 'required' } });
          }
        });
      },
      // Runs beside the other fields' errors, so one save reports every missing label. Zod leaves an issue's path
      // unset at the root.
      { when: ({ issues }) => !issues.some(({ path = [] }) => hidesLabels(path)) }
    )
  );

/** Whether an issue at `path` leaves the Languages, or which labels a Milestone has, unknown. */
function hidesLabels(path: readonly PropertyKey[]): boolean {
  const [field, , key] = path;
  return (
    path.length === 0 ||
    field === 'languages' ||
    (field === 'milestones' && (path.length <= 2 || (path.length === 3 && key === 'label')))
  );
}

/** The Languages among `languages` that `text` has nothing written in, in the order given. */
export function missingLanguages(text: Partial<Record<Lang, string>>, languages: readonly Lang[]): Lang[] {
  return languages.filter((language) => !text[language]?.trim());
}

/** Site settings that passed every rule. Only parseSiteSettings and parseNewSite produce one. */
const validSiteSettingsSchema = siteSettingsSchema.brand<'ValidSiteSettings'>();

/** A Slug and Site settings that passed every rule. Only parseNewSite produces one. */
const newSiteSchema = z
  .strictObject({
    slug: z.pipe(z.string().check(z.trim(), z.toLowerCase()), slugSchema),
    settings: validSiteSettingsSchema,
  })
  .brand<'ValidNewSite'>();

/** What the editor holds and sends: every field is required, except a Milestone's place, absent when it has none. */
export type SiteSettingsInput = z.input<typeof siteSettingsSchema>;
export type SiteSettings = z.output<typeof siteSettingsSchema>;
export type Birth = SiteSettings['birth'];
export type BirthDetails = Extract<Birth, { born: true }>['details'];
/** A file the Owner uploaded for the birth: the Birth details' photo or the Birth video. */
export type BirthMedia = NonNullable<SiteSettings['birthVideo']>;
export type Milestone = SiteSettings['milestones'][number];
export type Place = NonNullable<Milestone['place']>;
export type PageName = SiteSettings['pageName'];
export type TextPerLanguage = Milestone['label'];

export type ValidSiteSettings = z.output<typeof validSiteSettingsSchema>;
export type ValidNewSite = Readonly<z.output<typeof newSiteSchema>>;

/** Where onboarding and the editor start from. */
export const defaultSiteSettings: SiteSettings = {
  babyName: '',
  sex: 'unknown',
  dueDate: null,
  birth: { born: false, details: null },
  milestones: [],
  languages: ['en'],
  timezone: timeZoneSchema.parse('Europe/Rome'),
  theme: { palette: DEFAULT_PALETTE, font: DEFAULT_FONT },
  privacy: { showName: true, showSex: true },
  pageName: {},
  icon: null,
  birthVideo: null,
};

/** The Site settings alone, out of a Site that also holds what the Owner never edits directly. */
export function siteSettingsOf(site: SiteSettings): SiteSettings {
  return Object.fromEntries(
    Object.keys(defaultSiteSettings).map((key) => [key, site[key as keyof SiteSettings]])
  ) as SiteSettings;
}

/**
 * The baby's name wherever the Platform shows it to Visitors (the Public
 * page's title, a home screen, a Notification without a title), or null when
 * there is none or the Privacy settings hide it. They hide it only while
 * Waiting: the Born state announces it.
 */
export function shownBabyName(settings: Pick<SiteSettings, 'babyName' | 'birth' | 'privacy'>): string | null {
  const nameShown = settings.birth.born || settings.privacy.showName;
  return nameShown && settings.babyName ? settings.babyName : null;
}

/** The value at `path` in the raw input, to tell a missing field from one of the wrong type. */
function rawAt(input: unknown, path: readonly PropertyKey[]): unknown {
  let value: unknown = input;
  for (const key of path) {
    if (value === null || typeof value !== 'object') {
      return undefined;
    }
    value = (value as Record<PropertyKey, unknown>)[key];
  }
  return value;
}

/** Zod's issues as the errors forms show: a path to the field and a code its words come from. */
export function toErrors(issues: readonly z.core.$ZodIssue[], input: unknown): SiteSettingsError[] {
  return issues.flatMap((issue): SiteSettingsError[] => {
    const path = settingsPath(issue.path.join('.'));
    switch (issue.code) {
      case 'unrecognized_keys':
        return issue.keys.map((key) => ({ path: settingsPath([...issue.path, key].join('.')), code: 'unknownField' }));
      case 'invalid_type':
      case 'invalid_union': {
        const raw = rawAt(input, issue.path);
        return [{ path, code: raw === undefined || raw === null ? 'required' : 'invalidType' }];
      }
      case 'too_big':
        return [
          { path, code: issue.origin === 'number' ? 'outOfRange' : 'tooLong', params: { max: Number(issue.maximum) } },
        ];
      case 'too_small':
        return issue.origin === 'number'
          ? [{ path, code: 'outOfRange', params: { min: Number(issue.minimum) } }]
          : [{ path, code: 'required' }];
      case 'invalid_value':
        return [{ path, code: 'invalidOption' }];
      case 'invalid_format':
        return [{ path, code: 'invalidFormat' }];
      case 'custom':
        return [{ path, code: (issue.params?.code as SiteSettingsErrorCode | undefined) ?? 'invalidType' }];
      default:
        return [{ path, code: 'invalidType' }];
    }
  });
}

/** Rules that span fields or depend on the current time; they run once every field is valid. */
function crossFieldErrors(settings: SiteSettings, now: Date): SiteSettingsError[] {
  const errors: SiteSettingsError[] = [];
  if (settings.dueDate) {
    // Days compare as yyyy-MM-dd strings; addMonths clamps to the month's last day.
    const min = format(addMonths(now, -DUE_DATE_WINDOW_MONTHS), DAY_FORMAT);
    const max = format(addMonths(now, DUE_DATE_WINDOW_MONTHS), DAY_FORMAT);
    if (settings.dueDate < min || settings.dueDate > max) {
      errors.push({ path: settingsPath('dueDate'), code: 'outOfRange', params: { min, max } });
    }
  }
  if (settings.birth.born) {
    // Sex is required in the Born state even when Privacy settings hide it.
    if (!settings.babyName) {
      errors.push({ path: settingsPath('babyName'), code: 'required' });
    }
    if (settings.sex === 'unknown') {
      errors.push({ path: settingsPath('sex'), code: 'required' });
    }
    if (isAfter(parseISO(settings.birth.details.datetime), now)) {
      errors.push({ path: settingsPath('birth.details.datetime'), code: 'inFuture' });
    }
  }
  return errors;
}

export function parseSiteSettings(input: unknown, now: Date = new Date()): ParseResult<ValidSiteSettings> {
  const result = validSiteSettingsSchema.safeParse(input);
  if (!result.success) {
    return { ok: false, errors: toErrors(result.error.issues, input) };
  }
  const errors = crossFieldErrors(result.data, now);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: result.data };
}

/**
 * The Site settings the Birth dialog's previews draw: valid but for the name
 * and the Sex, which the dialog is still asking for. Null otherwise.
 */
export function parseBirthPreview(input: unknown, now: Date = new Date()): SiteSettings | null {
  const result = siteSettingsSchema.safeParse(input);
  if (!result.success) {
    return null;
  }
  const errors = crossFieldErrors(result.data, now).filter(({ path }) => path !== 'babyName' && path !== 'sex');
  return errors.length > 0 ? null : result.data;
}

/**
 * The body of a Site's creation: `{ slug, settings }`. The Slug is lowercased
 * and never changes afterwards. A new Site starts Waiting, with a Due date
 * for its Countdown: the birth is announced from Site settings, which is what
 * sends the birth notification.
 */
export function parseNewSite(input: unknown, now: Date = new Date()): ParseResult<ValidNewSite> {
  const result = newSiteSchema.safeParse(input);
  if (!result.success) {
    return { ok: false, errors: toErrors(result.error.issues, input) };
  }
  const errors = crossFieldErrors(result.data.settings, now).map((e) => ({
    ...e,
    path: settingsPath(`settings.${e.path}`),
  }));
  if (!result.data.settings.dueDate) {
    errors.push({ path: settingsPath('settings.dueDate'), code: 'required' });
  }
  if (result.data.settings.birth.born) {
    errors.push({ path: settingsPath('settings.birth'), code: 'invalidOption' });
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: result.data };
}
