export const announcementLocales = ["zh-Hant", "zh-Hans", "en", "ja", "ko"] as const;
export const unreadWindow = 14 * 86400000;
export type Category = "news" | "models";
export interface Picture {
  src: string;
  alt: string;
}
export type Block =
  | { type: "paragraph" | "heading" | "bullet"; text: string }
  | { type: "link"; text: string; href: string }
  | ({ type: "image" } & Picture);
export interface AnnouncementCopy {
  title: string;
  summary: string;
  cover?: Picture;
  body: Block[];
}
export interface AnnouncementHead {
  id: string;
  category: Category;
  startsAt: number;
  endsAt: number | null;
  unread: boolean;
  popup: boolean;
}
export type Announcement = AnnouncementHead & AnnouncementCopy;
