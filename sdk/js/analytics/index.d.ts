// SPDX-License-Identifier: Apache-2.0
type PageEvent = 'content_view' | 'cross_site_navigate' | 'cta_view' | 'cta_click'
  | 'subscribe_start' | 'discussion_open';
/** The owner-held semantic vocabulary, not automatic DOM instrumentation. */
export type AnalyticsEvent = PageEvent | 'intake_start' | 'link_open' | 'read_depth' | 'video_open'
  | 'video_start' | 'video_progress' | 'video_complete';
export const events: readonly AnalyticsEvent[];

/** Already-public coordinates; bounded transport validation does not resolve identities. */
export interface AnalyticsCoordinates {
  site: string;
  content_id: string;
  journey?: string;
  button?: string;
  placement?: string;
}

type VideoMilestone = 25 | 50 | 75;
type IntakeOrigin = { origin_site?: string; origin_content_id?: string; origin_button?: string };
type AnalyticsEventArguments =
  | [name: PageEvent, coordinates: AnalyticsCoordinates & { percent?: never; video?: never }]
  | [name: 'intake_start', coordinates: AnalyticsCoordinates & IntakeOrigin]
  | [name: 'link_open', coordinates: AnalyticsCoordinates & { button: string; destination_host?: string }]
  | [name: 'read_depth', coordinates: AnalyticsCoordinates & { percent: VideoMilestone | 100; video?: never }]
  | [name: 'video_open' | 'video_start' | 'video_complete', coordinates: AnalyticsCoordinates & { video: string; percent?: never }]
  | [name: 'video_progress', coordinates: AnalyticsCoordinates & { video: string; percent: VideoMilestone }];

export interface AnalyticsConfiguration {
  /** Exact explicit GA4 G- ID, at most 64 ASCII characters; not account/property certification. */
  measurementId: string;
  /** Exact resolved canonical public HTTP(S) URL, without credentials/query/fragment. */
  publicPageUrl: string;
  /** Fixed public campaign labels selected from the publication's declared links. */
  campaign?: { source: string; medium: string; name: string; content: string };
  /** External public domain selected by the publication's policy. The transport constructs a path-free referrer origin. */
  referrerDomain?: string;
  /** The content kind or family selected by the page's public model. */
  contentGroup?: string;
  /** The public release label bound by the build. */
  release?: string;
  /** Positive module-submitted event ceiling, at most 1000; default 1000. */
  maxEvents?: number;
  /** Positive tag-load timeout, at most 30000 milliseconds; default 10000. */
  loadTimeoutMs?: number;
}

export interface AnalyticsStatus {
  readonly consent: 'withheld' | 'granted' | 'withdrawn';
  readonly tag: 'not-requested' | 'loading' | 'loaded' | 'failed';
  readonly eventsSubmitted: number;
  /** A tag was requested; no recall or remote-delivery claim. */
  readonly mayHaveEffects: boolean;
}

export type AnalyticsSubmission = { readonly submitted: true }
  | { readonly submitted: false; readonly reason: AnalyticsStatus['consent'] | AnalyticsStatus['tag'] };

export interface AnalyticsController {
  status(): AnalyticsStatus;
  /** The Theme may recheck consent before the request and before configuring the loaded tag. */
  grant(stillAllowed?: () => boolean): Promise<AnalyticsStatus>;
  /** Terminal for this document; a later grant refuses with analytics_new_document_required. */
  withdraw(): AnalyticsStatus;
  /** onProcessed observes Google tag command completion. The callback timeout is 500 ms. */
  event(...args: [...AnalyticsEventArguments, transport?: { onProcessed: () => void }]): AnalyticsSubmission;
}

export class AnalyticsError extends Error {
  readonly code: string;
  constructor(code: string);
}

/** Import/create has no tag, timer, storage or listener effects; one owner per document. */
export function createAnalytics(configuration: AnalyticsConfiguration, browser?: Window): AnalyticsController;
