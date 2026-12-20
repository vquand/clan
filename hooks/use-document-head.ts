import { useEffect } from 'react';

/** Browser tab title and icon follow the open clan; the app icon stays when it has no picture. */
export function useDocumentHead(title: string, iconUrl?: string) {
  useEffect(() => {
    const previousTitle = document.title;
    document.title = title;
    const links = [
      ...document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]'),
    ];
    const previousIcons = links.map((link) => link.href);
    if (iconUrl) for (const link of links) link.href = iconUrl;
    return () => {
      document.title = previousTitle;
      links.forEach((link, index) => {
        link.href = previousIcons[index];
      });
    };
  }, [title, iconUrl]);
}
