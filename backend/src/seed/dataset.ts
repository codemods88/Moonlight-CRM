export const CITIES = [
  "Sacramento",
  "Elk Grove",
  "Roseville",
  "Folsom",
  "Davis",
  "Rocklin",
  "West Sacramento",
  "Rancho Cordova",
  "Woodland",
  "Lodi",
  "Auburn",
  "Vacaville",
  "Stockton",
] as const;

export const INDUSTRIES = [
  "Agriculture",
  "Automotive",
  "Construction",
  "Education",
  "Financial services",
  "Fitness",
  "Food & beverage",
  "Healthcare",
  "Hospitality",
  "Logistics",
  "Manufacturing",
  "Nonprofit",
  "Property management",
  "Retail",
  "Self storage",
  "Veterinary care",
] as const;

export const FIRST_NAMES = [
  "Alicia", "Marcus", "Priya", "Tomás", "Hannah", "Jordan", "Dana", "Elena", "Caleb", "Nina",
  "Owen", "Sofia", "Miles", "Rosa", "Elliot", "Amara", "Theo", "Jasmine", "Victor", "Leah",
  "Grant", "Maya", "Rafael", "Claire", "Desmond", "Ivy", "Malcolm", "Tessa", "Hugo", "Nora",
  "Simon", "Bianca", "Darius", "Fiona", "Leo", "Camille", "Andre", "Sadie", "Wesley", "Imani",
  "Colin", "Nadia", "Xavier", "Greta", "Jonah", "Selena", "Peter", "Yara", "Quentin", "Dahlia",
  "Bennett", "Lila", "Cormac", "Anika", "Reed", "Marisol", "Tobias", "Esme", "Gavin", "Ruth",
] as const;

export const LAST_NAMES = [
  "Whitfield", "Oyelaran", "Raman", "Ibarra", "Kowalski", "Ellery", "Alvarez", "Bennett", "Chow", "Delgado",
  "Espinoza", "Fairbanks", "Gallagher", "Hollis", "Ishida", "Jaramillo", "Keller", "Lindqvist", "Moreno", "Nakashima",
  "Ostrowski", "Pemberton", "Quintero", "Rasmussen", "Sandoval", "Thackeray", "Uribe", "Valdez", "Wexler", "Yamamoto",
  "Zamora", "Ashford", "Brennan", "Castellanos", "Duffey", "Eldridge", "Fontaine", "Grimaldi", "Haddad", "Iverson",
  "Jensen", "Kirkwood", "Lassiter", "Mbeki", "Navarro", "Obregon", "Pruitt", "Rahimi", "Sokolov", "Trujillo",
  "Underhill", "Voss", "Waverly", "Xiong", "Yates", "Zeller", "Beaumont", "Cortez", "Dubois", "Faulkner",
] as const;

export const STREETS = [
  "Capitol Ave", "J St", "Land Park Dr", "Fair Oaks Blvd", "Sunrise Blvd", "Folsom Blvd",
  "El Camino Ave", "Watt Ave", "Arden Way", "Howe Ave", "Madison Ave", "Greenback Ln",
  "Douglas Blvd", "Pleasant Grove Blvd", "Laguna Blvd", "Elk Grove Blvd", "Main St", "Oak Ave",
  "River Road", "Creekside Dr", "Valley Oak Ln", "Sierra Meadows Ct", "Vineyard Way", "Orchard Park Dr",
] as const;

export type BaseCompany = {
  name: string;
  industry: string;
  city: string;
  description: string;
};

export const BASE_COMPANIES: BaseCompany[] = [
  { name: "Larkspur Self Storage", industry: "Self storage", city: "Roseville", description: "Climate-controlled self storage with three Roseville locations." },
  { name: "Delta Ridge Vineyards", industry: "Agriculture", city: "Lodi", description: "Family-run vineyard and tasting room in the Lodi appellation." },
  { name: "Folsom Lake Dental Group", industry: "Healthcare", city: "Folsom", description: "Six-chair general and cosmetic dentistry practice." },
  { name: "Capitol Cold Storage", industry: "Logistics", city: "West Sacramento", description: "Refrigerated warehousing for regional produce distributors." },
  { name: "Riverbend Unified School District", industry: "Education", city: "Sacramento", description: "Public school district serving twelve K-8 campuses." },
  { name: "Sierra Oaks Veterinary Hospital", industry: "Veterinary care", city: "Sacramento", description: "Full-service small animal hospital and urgent care." },
  { name: "American River Brewing Co.", industry: "Food & beverage", city: "Sacramento", description: "Craft brewery and taproom on the American River Parkway." },
  { name: "Granite Bay Athletic Club", industry: "Fitness", city: "Roseville", description: "Membership athletic club with tennis and aquatics." },
  { name: "Yolo Valley Almond Growers", industry: "Agriculture", city: "Woodland", description: "Almond co-operative operating 2,400 acres in Yolo County." },
  { name: "Midtown Lofts HOA", industry: "Property management", city: "Sacramento", description: "Homeowners association for a 96-unit midtown loft building." },
  { name: "Pioneer Packaging", industry: "Manufacturing", city: "Rancho Cordova", description: "Corrugated packaging manufacturer serving Northern California." },
  { name: "Natomas Crossing Retail Center", industry: "Retail", city: "Sacramento", description: "Retail center anchored by a grocery and pharmacy." },
  { name: "Cordova Metal Works", industry: "Manufacturing", city: "Rancho Cordova", description: "Precision sheet metal fabrication shop." },
  { name: "Sutter Creek Inn", industry: "Hospitality", city: "Auburn", description: "Historic twenty-two room inn and event venue." },
  { name: "Arden Auto Body", industry: "Automotive", city: "Sacramento", description: "Collision repair center with three paint booths." },
  { name: "Elk Grove Community Church", industry: "Nonprofit", city: "Elk Grove", description: "Community church with a weekday preschool program." },
  { name: "Rocklin Logistics Park", industry: "Logistics", city: "Rocklin", description: "Multi-tenant distribution park off Interstate 80." },
  { name: "Harvest Moon Creamery", industry: "Food & beverage", city: "Davis", description: "Organic dairy and ice cream producer." },
  { name: "Placer Pediatric Partners", industry: "Healthcare", city: "Rocklin", description: "Pediatric primary care group with four offices." },
  { name: "Two Rivers Farm Supply", industry: "Agriculture", city: "Woodland", description: "Farm and ranch supply store serving Yolo County growers." },
];

export const COMPANY_PREFIXES = [
  "Golden State", "Capital City", "Sacramento Valley", "Sierra", "Delta", "Folsom", "Placer",
  "Yolo", "River City", "Camellia", "Almond Grove", "Harvest", "Summit", "Oakview", "Silverado",
  "Meridian", "Northgate", "Lakeside", "Fair Oaks", "Greenleaf",
] as const;

export const COMPANY_SUFFIXES = [
  "Property Group", "Logistics", "Dental Group", "Brewing Co.", "Family Farms",
  "Auto Repair", "Medical Center", "Retail Partners", "Construction", "Insurance Group",
  "Realty", "Manufacturing", "Distribution", "Roofing", "HVAC Services",
  "Restaurant Group", "Wellness Center", "Storage", "Academy", "Packaging",
] as const;

export const TITLES = [
  "Owner", "General Manager", "Operations Manager", "Facilities Director", "Controller",
  "Office Manager", "Homeowner", "Procurement Manager", "Practice Administrator", "Property Manager",
  "Sustainability Lead", "Plant Manager", "Executive Director", "Treasurer", "Facilities Coordinator",
] as const;

export const DEAL_LOST_REASONS = [
  "Went with a competitor",
  "Budget",
  "Timing",
  "Roof not suitable",
  "No response",
] as const;

export const TASK_QUEUES = [
  { name: "Hot leads", description: "Contacts who asked for pricing in the last two weeks." },
  { name: "Site surveys", description: "Roof and electrical assessments before proposal." },
  { name: "Renewals", description: "Annual maintenance and monitoring renewals." },
] as const;

export const TEAMS = [
  { name: "Commercial Sales", description: "Mid-market and commercial solar and storage." },
  { name: "Residential Sales", description: "Homeowner solar, battery and EV charging." },
  { name: "Customer Success", description: "Post-install support, service and renewals." },
] as const;

export const TICKET_CATEGORIES = ["Product issue", "Billing issue", "Feature request", "General inquiry"] as const;
export const TICKET_SOURCES = ["Email", "Chat", "Phone", "Form"] as const;
export const TICKET_STATUSES = ["New", "Waiting on contact", "Waiting on us", "Closed"] as const;

export const LIFECYCLE_STAGES = [
  "Subscriber",
  "Lead",
  "Marketing qualified lead",
  "Sales qualified lead",
  "Opportunity",
  "Customer",
  "Evangelist",
] as const;

export const LEAD_STATUSES = [
  "New",
  "Open",
  "In progress",
  "Open deal",
  "Attempted to contact",
  "Connected",
  "Bad timing",
  "Unqualified",
] as const;

export const PRIORITIES = ["High", "Medium", "Low"] as const;
