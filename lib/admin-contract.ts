import type { ClanData } from './clan-contract';

export interface AdminMemberInput {
  fullName: string;
  familiarName?: string;
  gender: 'male' | 'female' | 'other';
  clanRelation: 'lineage' | 'marriage';
  birthYear?: number | string;
  birthDate?: string;
  siblingOrder?: number | string;
  status?: 'living' | 'deceased' | 'unknown';
  deathYear?: number | string;
  deathDate?: string;
  ageAtDeath?: number | string;
  ageAtDeathQualifier?: 'exact' | 'approximately' | 'under';
  ageGroup?: 'senior';
  avatarStyle?: 'default' | 'style-1' | 'style-2' | 'style-3';
  avatarImageUrl?: string;
  isClanHead?: boolean;
  isPreviousClanHead?: boolean;
  confirmClanHeadChange?: boolean;
  deathAnniversaryLunarDay?: number | string;
  deathAnniversaryLunarMonth?: number | string;
  hometown?: string;
  residence?: string;
  biography?: string;
  parentIds: string[];
  spouseIds: string[];
}

export interface AdminEventInput {
  title: string;
  type: 'death-anniversary' | 'clan-ceremony' | 'gathering';
  calendar: 'solar' | 'lunar';
  day: number | string;
  month: number | string;
  recurrence: 'annual' | 'once';
  year?: number | string;
  relatedMemberIds: string[];
  location: string;
  locationId?: string;
  locationName?: string;
  locationAddress?: string;
  locationGoogleMapUrl?: string;
  saveLocation?: boolean;
  description?: string;
  solarDates?: Record<number, string>;
}

export interface AdminLocationInput {
  name: string;
  address: string;
  googleMapUrl?: string;
}

export type AdminData = ClanData;

export interface RootClan {
  id: string;
  name: string;
  avatarImageUrl?: string;
  memberCount: number;
  eventCount: number;
  accountCount: number;
}

export interface RootAccount {
  id: string;
  name: string;
  clanIds: string[];
}

/** An AI agent (MCP client) that root or an account connected through OAuth. */
export interface RootAgent {
  /** The OAuth grant ID; disconnecting revokes it. */
  id: string;
  /** Who signed in: `root`, or an account ID. */
  userId: string;
  userRole: 'root' | 'account';
  userName: string | null;
  clientId: string;
  /** Self-chosen by the client unless `clientDomain` is set. */
  clientName: string;
  clientDomain: string | null;
  /** Where the client's sign-in sent its tokens. */
  redirectHost: string | null;
  scope: string[];
  createdAt: string;
  expiresAt: string | null;
}

export interface RootAgentList {
  /** False until MCP is set up on the site. */
  enabled: boolean;
  /** The URL MCP clients connect to. */
  endpoint: string | null;
  agents: RootAgent[];
}

/** The root API key's status; `key` is present only right after it is made. */
export interface RootApiKeyStatus {
  createdAt: string | null;
  key?: string;
}

export interface RootAccountInput {
  name?: string;
  password?: string;
  clanIds?: string[];
}
