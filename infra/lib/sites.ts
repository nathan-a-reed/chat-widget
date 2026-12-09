import type { EnvironmentName } from './config.ts';

/** A site that may embed the widget. Adding a site means adding an entry here and deploying. */
export interface SiteConfig {
  /** Short label for logs and dashboards; also the last part of the site key. */
  readonly name: string;
  /** Public identifier in the embed snippet's `data-site-key`: `pk_<test|live>_<name>`. */
  readonly siteKey: string;
  /** Origins of the pages that may embed the widget with this key. */
  readonly allowedOrigins: readonly string[];
  /** Agents the site may start. */
  readonly agents: readonly string[];
}

export const siteKeyPrefixes: Readonly<Record<EnvironmentName, string>> = {
  test: 'pk_test_',
  prod: 'pk_live_',
};

export const sites: Readonly<Record<EnvironmentName, readonly SiteConfig[]>> = {
  test: [
    {
      name: 'portfolio',
      siteKey: 'pk_test_portfolio',
      allowedOrigins: ['https://test.nathanreed.dev'],
      agents: ['portfolio-guide'],
    },
  ],
  prod: [
    {
      name: 'portfolio',
      siteKey: 'pk_live_portfolio',
      allowedOrigins: ['https://nathanreed.dev'],
      agents: ['portfolio-guide'],
    },
  ],
};
