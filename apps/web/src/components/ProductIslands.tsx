'use client';
import dynamic from 'next/dynamic';

/**
 * Each product's interactive site component, loaded on its own (performance plan, stage 1). Imported directly, the site page made every
 * business's site download and run all ten products' code; through next/dynamic each site gets only its own. The HTML does not change:
 * these still render on the server (ssr stays on). This has to be a client module: a dynamic import in the server page is not split.
 */
export const MedicalSections = dynamic(() => import('./MedicalSite').then((m) => m.MedicalSections));
export const RestaurantMenu = dynamic(() => import('./RestaurantSite').then((m) => m.RestaurantMenu));
export const Storefront = dynamic(() => import('./StoreSite').then((m) => m.Storefront));
export const EstateSite = dynamic(() => import('./EstateSite').then((m) => m.EstateSite));
export const AutoSite = dynamic(() => import('./AutoSite').then((m) => m.AutoSite));
export const LearnSite = dynamic(() => import('./LearnSite').then((m) => m.LearnSite));
export const BuildSite = dynamic(() => import('./BuildSite').then((m) => m.BuildSite));
export const BusinessSite = dynamic(() => import('./BusinessSite').then((m) => m.BusinessSite));
export const BookingWizard = dynamic(() => import('./BookingWizard').then((m) => m.BookingWizard));
export const ManageBooking = dynamic(() => import('./BookingWizard').then((m) => m.ManageBooking));
