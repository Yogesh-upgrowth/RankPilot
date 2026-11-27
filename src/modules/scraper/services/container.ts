import { RobotsService } from './robotsService';
import { ScrapeService } from './scrapeService';

/** Tiny service locator so tests can swap the network-facing services without touching the crawl logic. */
export const services = {
  scrape: new ScrapeService(),
  robots: new RobotsService(),
};

export function resetRobotsCache() {
  services.robots = new RobotsService();
}
