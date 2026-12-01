import { AvailabilityType, Facing, RentalFlat, Society } from '../models/rent.models';
import { directImageUrl } from './drive';
import { IMG } from './images';
import { SOCIETIES } from './rent.data';

/**
 * Societies from the sheet's "Societies" tab, merged with the ones built into the site.
 * A built-in society keeps its full details (photos, reviews, nearby places); a society added only in the sheet is
 * used as the sheet describes it — it needs a latitude / longitude, or it can't be put on the map and is skipped.
 */
/** Only real Google Maps links are passed on to "View on Google Maps". */
export const safeMapUrl = (u: unknown): string | undefined => {
  const s = String(u ?? '').trim();
  return /^https:\/\/(www\.)?(google\.[a-z.]+\/maps|maps\.google\.[a-z.]+|maps\.app\.goo\.gl|goo\.gl\/maps)/i.test(s) ? s : undefined;
};

export function mergeFeedSocieties(feed: Partial<Society>[] | undefined): Society[] {
  const out = [...SOCIETIES];
  for (const s of feed ?? []) {
    if (!s.id || !s.name) continue;
    const mapUrl = safeMapUrl(s.mapUrl);
    const builtIn = out.findIndex(x => x.id === s.id);
    if (builtIn >= 0) { if (mapUrl) out[builtIn] = { ...out[builtIn], mapUrl }; continue; }
    const lat = Number(s.lat), lng = Number(s.lng);
    if (!lat || !lng) continue;
    const images = (s.images ?? []).map(directImageUrl);
    out.push({
      id: String(s.id), name: String(s.name), builder: s.builder ?? '', locality: s.locality ?? '', city: s.city ?? 'Hyderabad',
      pincode: s.pincode ?? '', lat, lng, rating: Number(s.rating) || 0, reviewsCount: Number(s.reviewsCount) || 0,
      totalAcres: Number(s.totalAcres) || 0, towers: Number(s.towers) || 0, totalUnits: Number(s.totalUnits) || 0,
      completedYear: Number(s.completedYear) || 0, bhkTypes: s.bhkTypes ?? [], highlights: s.highlights ?? [], amenities: s.amenities ?? [],
      about: s.about ?? '', coverImage: images[0] ?? '', images, nearby: [], reviews: [],
      ...(mapUrl ? { mapUrl } : {}),
    });
  }
  return out;
}

/**
 * A society added in the sheet without its own photos borrows its flats' photos for the map card and popup
 * (instead of a stock building picture that isn't the real place). No flat photos either → a stock picture.
 */
export function withFlatPhotos(societies: Society[], flats: RentalFlat[]): Society[] {
  return societies.map((s, i) => {
    if (s.coverImage) return s;
    const photos = flats.filter(f => f.societyId === s.id).flatMap(f => f.images).slice(0, 8);
    const stock = IMG.towers[i % IMG.towers.length];
    return { ...s, coverImage: photos[0] ?? stock, images: s.images.length ? s.images : photos.length ? photos : [stock] };
  });
}

/**
 * Feed rows are typed in by people through a form — anything a tenant can't rely on is dropped here
 * (unknown society, missing / silly rent or size), and Drive photo links are turned into images.
 */
const AVAILABILITY_TYPES: AvailabilityType[] = ['now', 'soon', 'date', 'occupied'];

export function cleanFeedFlat(f: Partial<RentalFlat>, societies: Society[] = SOCIETIES): RentalFlat | null {
  const society = societies.find(s => s.id === f.societyId);
  // "Occupied" flats stay in the sheet but are not shown to tenants
  if (f.availabilityType === 'occupied') return null;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v));
  const rent = n(f.rent), area = n(f.areaSqft), bhk = n(f.bhk);
  if (!f.id || !society || !(rent >= 1000) || !(area >= 200) || !(bhk >= 1 && bhk <= 5 && Number.isInteger(bhk * 2))) return null;
  const maintenance = n(f.maintenance) >= 0 ? n(f.maintenance) : 0;
  const deposit = n(f.deposit) > 0 ? n(f.deposit) : 0;
  const depositMonths = n(f.depositMonths) > 0 ? n(f.depositMonths) : deposit && rent ? Math.round(deposit / rent) : 0;
  return {
    id: String(f.id), code: f.code ?? String(f.id).toUpperCase(), societyId: society.id, bhk, title: f.title || `${bhk} BHK Apartment`,
    rent, maintenance, depositMonths, deposit, areaSqft: area,
    bathrooms: n(f.bathrooms) || bhk, balconies: n(f.balconies) >= 0 ? n(f.balconies) : 1,
    furnishing: f.furnishing || 'Semi Furnished', facing: (f.facing || '') as Facing,
    floor: n(f.floor) >= 0 ? n(f.floor) : 1, totalFloors: n(f.totalFloors) || Math.max(1, n(f.floor) || 1),
    availableFrom: f.availableFrom ?? new Date().toISOString().slice(0, 10), tenantType: f.tenantType ?? 'Both Allowed',
    propertyAge: f.propertyAge ?? '', parking: f.parking ?? '', petsAllowed: !!f.petsAllowed && !f.petsCaseByCase,
    ...(f.petsCaseByCase ? { petsCaseByCase: true } : {}),
    ...(f.furnishingItems ? { furnishingItems: String(f.furnishingItems).slice(0, 1500) } : {}),
    ...(f.availabilityType && AVAILABILITY_TYPES.includes(f.availabilityType) ? { availabilityType: f.availabilityType } : {}),
    verified: !!f.verified, availability: f.availability ?? 'unknown', lastVerifiedAt: f.lastVerifiedAt ?? null,
    postedOn: f.postedOn ?? new Date().toISOString().slice(0, 10),
    description: f.description || `${bhk} BHK in ${society.name}, ${society.locality}.`,
    images: (f.images ?? []).map(directImageUrl),
    ...(f.floorPlan ? { floorPlan: directImageUrl(f.floorPlan) } : {}),
    ...(f.videoUrl ? { videoUrl: f.videoUrl } : {}),
  };
}
