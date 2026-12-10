/**
 * Samvat 2083 themes (framework notes §18) as Screener sub-sectors, for the Micro Monopolies
 * theme filter. "Smaller and early-stage companies" is a size cut, not an industry: the page's
 * market-cap range covers it. Sub-sectors marked in comments are matches where the article
 * only describes the theme.
 */
export type MicroTheme = { id: string; label: string; subs: string[] };

export const MICRO_THEMES: MicroTheme[] = [
  {
    id: "power",
    label: "Power, grid and renewables",
    subs: [
      "Power Generation",
      "Power - Transmission",
      "Power Distribution",
      "Integrated Power Utilities",
      "Power Trading",
      "Heavy Electrical Equipment",
      "Other Electrical Equipment", // match
      "Cables - Electricals",
    ],
  },
  {
    id: "infra",
    label: "Infrastructure and capex",
    subs: [
      "Civil Construction",
      "Railway Wagons",
      "Construction Vehicles",
      "Compressors, Pumps & Diesel Engines", // match
      "Industrial Products", // match
      "Road AssetsToll, Annuity, Hybrid-Annuity",
      "Port & Port services",
      "Airport & Airport services", // match
      "Dredging", // match
      "Logistics Solution Provider",
      "Water Supply & Management",
    ],
  },
  { id: "defence", label: "Defence and aerospace", subs: ["Aerospace & Defense", "Ship Building & Allied Services"] },
  {
    id: "financials",
    label: "Banks and financials",
    subs: [
      "Private Sector Bank",
      "Public Sector Bank",
      "Other Bank",
      "Non Banking Financial Company (NBFC)",
      "Housing Finance Company",
      "Microfinance Institutions",
      "Life Insurance",
      "General Insurance",
      "Asset Management Company",
      "Stockbroking & Allied",
      "Depositories, Clearing Houses and Other Intermediaries",
      "Exchange and Data Platform",
      "Financial Products Distributor",
      "Insurance Distributors",
      "Financial Technology (Fintech)", // match
    ],
  },
  {
    id: "consumption",
    label: "Domestic consumption",
    subs: [
      "2/3 Wheelers",
      "Passenger Cars & Utility Vehicles",
      "Auto Dealer",
      "Consumer Electronics",
      "Household Appliances",
      "Houseware", // match
      "Diversified Retail",
      "Speciality Retail",
      "E-Retail/ E-Commerce",
      "Hotels & Resorts",
      "Restaurants",
      "Tour, Travel Related Services",
      "Airline",
      // Discretionary and staples: matches
      "Footwear",
      "Garments & Apparels",
      "Gems, Jewellery And Watches",
      "Leisure Products",
      "Packaged Foods",
      "Personal Care",
      "Household Products",
      "Dairy Products",
      "Diversified FMCG",
    ],
  },
  {
    id: "manufacturing",
    label: "Manufacturing and electronics",
    subs: [
      "Computers Hardware & Equipments", // match
      "Telecom - Equipment & Accessories", // match
      "Consumer Electronics", // match
      "Auto Components & Equipments", // match
      "Specialty Chemicals",
    ],
  },
  {
    id: "tech",
    label: "Technology and digital infrastructure",
    subs: [
      "Computers - Software & Consulting",
      "IT Enabled Services",
      "Software Products",
      "Business Process Outsourcing (BPO)/ Knowledge Process Outsourcing (KPO)", // match
      "Data Processing Services", // match
      "Telecom - Infrastructure", // match
    ],
  },
  {
    id: "healthcare",
    label: "Healthcare and pharma",
    subs: [
      "Hospital",
      "Pharmaceuticals",
      "Healthcare Service Provider",
      "Healthcare Research, Analytics & Technology",
      "Medical Equipment & Supplies", // match
      "Biotechnology", // match
    ],
  },
  {
    id: "housing",
    label: "Housing-linked and materials",
    subs: [
      "Residential, Commercial Projects",
      "Cement & Cement Products",
      "Paints",
      "Ceramics",
      "Sanitary Ware", // match
      "Plastic Products - Industrial",
      "Plywood Boards/ Laminates", // match
      "Granites & Marbles", // match
      "Other Construction Materials",
    ],
  },
  {
    id: "energy",
    label: "Energy and commodities",
    subs: [
      "Oil Exploration & Production",
      "Refineries & Marketing",
      "Gas Transmission/Marketing",
      "LPG/CNG/PNG/LNG Supplier",
      "Oil Equipment & Services", // match
      "Offshore Support Solution Drilling", // match
      "Coal", // match
      "Iron & Steel",
      "Aluminium",
      "Copper",
      "Zinc",
      "Diversified Metals",
      "Precious Metals",
      "Ferro & Silica Manganese", // match
      "Sponge Iron", // match
    ],
  },
];

/** Sub-sectors of a theme id, or null for "all". */
export function themeSubs(id: string | null | undefined): Set<string> | null {
  const t = MICRO_THEMES.find((x) => x.id === id);
  return t ? new Set(t.subs) : null;
}
