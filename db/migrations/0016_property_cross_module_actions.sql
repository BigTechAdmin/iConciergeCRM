-- =============================================================================
-- 0016_property_cross_module_actions.sql
-- Add cross-module links to the Property cog menu (Customer, Rates, Waste,
-- Service Requests, Payments, Animals/Dangerous dogs). These modules are not
-- built yet, so each item is marked "future": true with the target "module".
-- The UI shows them and, when clicked, explains the module is coming soon —
-- the link is already wired to the property so it lights up when the module
-- is switched on. Nothing here is hardcoded in the client.
-- =============================================================================
UPDATE meta.grid_view
   SET row_actions = '[
      {"code":"view",         "label":"View",                  "icon":"eye"},
      {"code":"edit",         "label":"Edit Property",         "icon":"pencil",   "permission":"property.property.edit"},
      {"code":"subdivide",    "label":"Subdivide",             "icon":"scissors", "permission":"property.transfer.edit"},
      {"code":"parcels",      "label":"Parcels & Titles",      "icon":"map"},
      {"code":"attributes",   "label":"Attributes / Messages", "icon":"flag"},
      {"code":"improvements", "label":"Improvements",          "icon":"home"},
      {"code":"attach",       "label":"Attach Document",       "icon":"paperclip","permission":"property.attachment.add"},
      {"code":"ownership",    "label":"Change of Ownership",   "icon":"users",    "permission":"property.transfer.edit"},
      {"code":"audit",        "label":"Audit History",         "icon":"history"},
      {"code":"show_customer",        "label":"Show Customer",        "icon":"user",     "future":true, "module":"customers",       "moduleLabel":"Customers"},
      {"code":"show_rates",           "label":"Show Rates",           "icon":"dollar",   "future":true, "module":"rates",           "moduleLabel":"Rates"},
      {"code":"pay_rates",            "label":"Pay Rates",            "icon":"dollar",   "future":true, "module":"rates",           "moduleLabel":"Rates"},
      {"code":"show_payments",        "label":"Show Payments",        "icon":"dollar",   "future":true, "module":"finance",         "moduleLabel":"Payments"},
      {"code":"show_service_requests","label":"Show Service Requests","icon":"bell",     "future":true, "module":"service_requests","moduleLabel":"Service Requests"},
      {"code":"show_waste_bookings",  "label":"Show Waste Bookings",  "icon":"truck",    "future":true, "module":"waste",           "moduleLabel":"Waste"},
      {"code":"add_dangerous_dog",    "label":"Add a Dangerous Dog",  "icon":"paw",      "future":true, "module":"animals",         "moduleLabel":"Animals"},
      {"code":"view_dangerous_dog",   "label":"View Dangerous Dog",   "icon":"paw",      "future":true, "module":"animals",         "moduleLabel":"Animals"}
   ]'::jsonb
 WHERE code = 'ALL_PROPERTIES';
