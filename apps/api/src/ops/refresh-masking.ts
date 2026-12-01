/* =============================================================================
 * Build 66: the masking a refresh applies when contact details are SCRAMBLED.
 *
 * The same SQL as Refresh-Test.bat (refresh-test-windows.ps1, its $sql and
 * $identitySql blocks), so Administration, Refresh Test from Live and the batch
 * file make the same copy. db/mlr66test.js fails the build if the two ever
 * differ, and db/environmenttest.js already fails it when the database gains a
 * contact column the batch file's block does not cover. Change both together.
 * ============================================================================= */

/** Every email address and mobile number, and the stored record of what was sent where. */
export const CONTACT_SCRAMBLE_SQL = String.raw`BEGIN;
-- ---------------------------------------------------------------------------
-- THE RESIDENT REGISTER AND THE PEOPLE AROUND IT
-- ---------------------------------------------------------------------------
UPDATE property.customer
   SET email  = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'resident+' || left(md5(id::text), 10) || '@example.com' END,
       mobile = CASE WHEN mobile IS NULL OR mobile = '' THEN mobile
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END,
       phone  = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
-- The additional-contact register: the resident's partner, their agent, the
-- person to ring about the property. Every bit as real as the customer's own
-- details and just as easy to forget.
UPDATE property.customer_contact
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'contact+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
-- THE RESIDENT'S LOGIN IDENTITY, and the one this block used to miss. A portal
-- account IS an email address: leaving it behind meant a scrambled copy still
-- held every registered resident's sign-in name, which is the single most
-- identifying thing in the whole database.
--
-- Seeded from customer_id rather than the row's own id, and NOT truncated. The
-- prefix is the same hash property.customer got, so the two can still be read
-- as the same invented person; the hash is left whole because this column is
-- UNIQUE, and a ten-character hash that collided on a large council would abort
-- the entire scramble and leave the real register in the copy.
UPDATE property.portal_account
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'resident+' || md5(customer_id::text) || '@example.com' END;
-- AND THE TWO TABLES THAT CARRY THE SAME ADDRESS ALONGSIDE IT.
--
-- A confirmation in flight holds the address being proven, which on a change of
-- sign-in address is one the council does not even hold on the account yet, so
-- scrambling the account above would leave the REAL new address sitting in this
-- table. The rows are deleted rather than scrambled: a half-finished
-- confirmation is not something anybody wants to find working in a test copy,
-- and a code that is still live in a refreshed environment is a live code.
DELETE FROM property.portal_email_verification;
-- Emailed password links carry the address they went to and a token that
-- sets a password, so they go for the same reason the confirmations do.
DELETE FROM property.portal_password_link;
-- The resident's own security history keeps the address alongside the account
-- reference, so the record survives the account being erased. That is right in
-- production and it is a second copy of every sign-in address in a test copy.
-- Seeded from account_id so it still reads as the same invented person as the
-- account above, and rows whose account has gone are simply emptied, because
-- there is nothing left to derive a consistent name from.
UPDATE property.portal_account_event
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    WHEN account_id IS NULL THEN NULL
                    ELSE 'resident+' || md5(account_id::text) || '@example.net' END;
-- ---------------------------------------------------------------------------
-- STAFF, JOB APPLICANTS AND COUNCILLORS
--
-- These are not residents, which is exactly why they were forgotten. They are
-- still people whose work addresses and mobile numbers the council holds, and a
-- copy handed to an implementation partner hands over the staff directory with
-- it. A job applicant has not even agreed to be a customer of the council.
-- ---------------------------------------------------------------------------
-- Left whole rather than truncated: platform.app_user.email is UNIQUE. Staff
-- sign in with their username, so a scrambled copy still signs in.
UPDATE platform.app_user
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'user+' || md5(id::text) || '@example.net' END;
UPDATE property.employee
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'staff+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.applicant
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'applicant+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.councillor
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'councillor+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
-- ---------------------------------------------------------------------------
-- COMMUNITY ENGAGEMENT, CONSULTATION AND CAMPAIGNS
--
-- engagement_participant.email is marked confidential in the schema for a
-- reason: a submission to a consultation is a political opinion with a name
-- attached to it.
-- ---------------------------------------------------------------------------
-- Left whole rather than truncated: this column is UNIQUE as well.
UPDATE property.engagement_participant
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'participant+' || md5(id::text) || '@example.net' END;
UPDATE property.engagement_project
   SET project_manager_email = CASE WHEN project_manager_email IS NULL OR project_manager_email = '' THEN project_manager_email
                    ELSE 'pm+' || left(md5(id::text), 10) || '@example.net' END;
UPDATE property.community_contact
   SET email  = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'community+' || left(md5(id::text), 10) || '@example.net' END,
       mobile = CASE WHEN mobile IS NULL OR mobile = '' THEN mobile
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END,
       phone  = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.community_organisation
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'org+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
-- A SNAPSHOT OF THE ADDRESS AT SEND TIME, one row per message. Scrambling the
-- contact register and leaving these behind would keep a per-message log of
-- exactly where every notice went, which is the same disclosure with a date on
-- it. to_address holds either an email address or a mobile number, so the
-- replacement follows the shape of what is there.
UPDATE property.community_campaign_recipient
   SET to_address = CASE WHEN to_address IS NULL OR to_address = '' THEN to_address
                    WHEN to_address LIKE '%@%' THEN 'sent+' || left(md5(id::text), 10) || '@example.net'
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
-- The same snapshot, for event invitations.
UPDATE property.community_event_invitation
   SET to_address = CASE WHEN to_address IS NULL OR to_address = '' THEN to_address
                    WHEN to_address LIKE '%@%' THEN 'invite+' || left(md5(id::text), 10) || '@example.net'
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.community_event_attendee
   SET person_email = CASE WHEN person_email IS NULL OR person_email = '' THEN person_email
                    ELSE 'attendee+' || left(md5(id::text), 10) || '@example.net' END,
       person_phone = CASE WHEN person_phone IS NULL OR person_phone = '' THEN person_phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
-- ---------------------------------------------------------------------------
-- WHAT WAS SENT, AND WHERE IT WENT
-- ---------------------------------------------------------------------------
-- One row per resident per channel per notice, each carrying the address it was
-- actually sent to. On a council that has been running a year this is the
-- largest copy of the contact register in the database.
UPDATE property.notification_delivery
   SET sent_to = CASE WHEN sent_to IS NULL OR sent_to = '' THEN sent_to
                    WHEN sent_to LIKE '%@%' THEN 'delivered+' || left(md5(id::text), 10) || '@example.net'
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.range_notification
   SET recipient = CASE WHEN recipient IS NULL OR recipient = '' THEN recipient
                    WHEN recipient LIKE '%@%' THEN 'range+' || left(md5(id::text), 10) || '@example.net'
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
-- ---------------------------------------------------------------------------
-- MONEY: DEBTORS, CREDITORS, HARDSHIP AND PAYROLL
--
-- A hardship application is a resident telling the council they cannot pay.
-- ---------------------------------------------------------------------------
UPDATE property.ar_debtor
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'debtor+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
-- Build 58: who paid at the counter, and where the receipt was emailed.
UPDATE property.counter_receipt
   SET payer_email = CASE WHEN payer_email IS NULL OR payer_email = '' THEN payer_email
                          ELSE 'payer+' || left(md5(id::text), 10) || '@example.net' END,
       emailed_to = CASE WHEN emailed_to IS NULL OR emailed_to = '' THEN emailed_to
                         ELSE 'payer+' || left(md5(id::text), 10) || '@example.net' END,
       payer_name = CASE WHEN payer_name IS NULL OR payer_name = '' THEN payer_name
                         ELSE 'Payer ' || left(md5(id::text), 6) END;
-- Where an overdue-rates reminder was addressed.
UPDATE property.ar_dunning_action
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'dunning+' || left(md5(id::text), 10) || '@example.net' END;
UPDATE property.ap_creditor
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'creditor+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END,
       orders_email = CASE WHEN orders_email IS NULL OR orders_email = '' THEN orders_email
                    ELSE 'orders+' || left(md5(id::text), 10) || '@example.net' END;
-- Build 46: where a purchase order was emailed, where a captured invoice came
-- from, and the officer told of a new request, each with the supplier's or
-- officer's address scrambled like the rest.
UPDATE property.po_send_log
   SET to_email = CASE WHEN to_email IS NULL OR to_email = '' THEN to_email ELSE 'orders+' || left(md5(id::text), 10) || '@example.net' END;
UPDATE property.ap_capture_item
   SET from_email = CASE WHEN from_email IS NULL OR from_email = '' THEN from_email ELSE 'invoices+' || left(md5(id::text), 10) || '@example.net' END;
UPDATE property.sr_officer_notice
   SET to_email = CASE WHEN to_email IS NULL OR to_email = '' THEN to_email ELSE 'officer+' || left(md5(id::text), 10) || '@example.net' END;
-- Where a tender invitation went: the supplier's address at the time, which
-- a resend uses, so it goes with the supplier's own.
UPDATE property.procurement_tender_invite
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'tender+' || left(md5(id::text), 10) || '@example.net' END;
-- The address a community organisation invited a member by (build 42).
UPDATE property.cgrant_org_member
   SET invited_email = CASE WHEN invited_email IS NULL OR invited_email = '' THEN invited_email
                            ELSE 'member+' || left(md5(id::text), 10) || '@example.net' END;
-- A club's contact on a seasonal sportsground application (build 43).
UPDATE property.sg_application
   SET contact_email = CASE WHEN contact_email IS NULL OR contact_email = '' THEN contact_email
                            ELSE 'club+' || left(md5(id::text), 10) || '@example.net' END,
       contact_phone = CASE WHEN contact_phone IS NULL OR contact_phone = '' THEN contact_phone
                            ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END,
       contact_name = CASE WHEN contact_name IS NULL OR contact_name = '' THEN contact_name ELSE 'Club contact ' || left(md5(id::text), 6) END;
-- A driver's licence number on the fleet register (build 43).
UPDATE property.fleet_driver
   SET licence_number = CASE WHEN licence_number IS NULL OR licence_number = '' THEN licence_number ELSE 'TEST' || lpad(abs(hashtext(id::text) % 100000)::text, 5, '0') END,
       key_credential = NULL;
-- Where a survey invitation went (build 44), and a sub-brand's sender and reply addresses.
UPDATE property.svy_invitation
   SET to_address = CASE WHEN to_address IS NULL OR to_address = '' THEN to_address
                         WHEN to_address LIKE '%@%' THEN 'survey+' || left(md5(id::text), 10) || '@example.net'
                         ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.sub_brand
   SET sender_address = CASE WHEN sender_address IS NULL OR sender_address = '' THEN sender_address ELSE 'brand+' || left(md5(id::text), 10) || '@example.net' END,
       reply_to = CASE WHEN reply_to IS NULL OR reply_to = '' THEN reply_to ELSE 'brandreply+' || left(md5(id::text), 10) || '@example.net' END;
-- A person sent a document to sign by email (build 45), and the bounce mailbox and sending domain for mail-outs.
UPDATE property.sign_party
   SET email = CASE WHEN email IS NULL OR email = '' THEN email ELSE 'signer+' || left(md5(id::text), 10) || '@example.net' END
 WHERE kind = 'email';
UPDATE property.community_settings
   SET bounce_mailbox = CASE WHEN bounce_mailbox IS NULL OR bounce_mailbox = '' THEN bounce_mailbox ELSE 'bounces+' || left(md5(id::text), 10) || '@example.net' END,
       seed_list = '{}';
UPDATE property.email_suppression
   SET address = 'suppressed+' || left(md5(address), 12) || '@example.net' WHERE address NOT LIKE '%@example.net';
-- An IT supplier's support address for its service levels (build 41), with the supplier's own.
UPDATE property.itsm_supplier_sla
   SET contact_email = CASE WHEN contact_email IS NULL OR contact_email = '' THEN contact_email
                            ELSE 'itsupport+' || left(md5(id::text), 10) || '@example.net' END;
-- A venue event's contact, and where its event orders were sent (M18), and
-- the staff address a scheduled report went to (BR-22).
UPDATE property.venue_event
   SET contact_email = CASE WHEN contact_email IS NULL OR contact_email = '' THEN contact_email
                            ELSE 'event+' || left(md5(id::text), 10) || '@example.net' END,
       contact_phone = CASE WHEN contact_phone IS NULL OR contact_phone = '' THEN contact_phone
                            ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.venue_event_order
   SET sent_to = CASE WHEN sent_to IS NULL OR sent_to = '' THEN sent_to
                      ELSE 'order+' || left(md5(id::text), 10) || '@example.net' END;
UPDATE property.report_schedule_run
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'report+' || left(md5(id::text), 10) || '@example.net' END;
-- The officer a developer contributions alert was emailed to (DC-14).
UPDATE property.contribution_alert_sent
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'dcalert+' || left(md5(id::text), 10) || '@example.net' END;
-- A prosecution's defendant address (WP13.11).
UPDATE property.prosecution
   SET defendant_address = CASE WHEN defendant_address IS NULL OR defendant_address = '' THEN defendant_address
                                ELSE 'Test address ' || left(md5(id::text), 6) END;
-- Bushfire brigade volunteers: their contact details, next of kin and medical
-- information (WP13.20). A test copy that kept these could ring a real member.
UPDATE property.volunteer
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'volunteer+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END,
       address = CASE WHEN address IS NULL OR address = '' THEN address
                      ELSE 'Test address ' || left(md5(id::text), 6) END,
       next_of_kin_name = CASE WHEN next_of_kin_name IS NULL OR next_of_kin_name = '' THEN next_of_kin_name
                               ELSE 'Next of kin ' || left(md5(id::text), 4) END,
       next_of_kin_phone = CASE WHEN next_of_kin_phone IS NULL OR next_of_kin_phone = '' THEN next_of_kin_phone
                                ELSE '0491571' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.volunteer_medical SET information = NULL WHERE information IS NOT NULL;
-- A new starter's own details (WP09.02): tax file number, bank account and an
-- emergency contact. None of it has any business in a test copy.
UPDATE property.new_starter_entry
   SET tfn = NULL, bank_bsb = NULL, bank_account_number = NULL, bank_account_name = NULL,
       super_member_number = NULL, token_nonce = NULL,
       link_sent_to = CASE WHEN link_sent_to IS NULL OR link_sent_to = '' THEN link_sent_to
                           ELSE 'starter+' || left(md5(id::text), 10) || '@example.net' END,
       emergency_name = CASE WHEN emergency_name IS NULL OR emergency_name = '' THEN emergency_name
                             ELSE 'Contact ' || left(md5(id::text), 4) END,
       emergency_phone = CASE WHEN emergency_phone IS NULL OR emergency_phone = '' THEN emergency_phone
                              ELSE '0491572' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.hr_letter
   SET sent_to = CASE WHEN sent_to IS NULL OR sent_to = '' THEN sent_to
                      ELSE 'candidate+' || left(md5(id::text), 10) || '@example.net' END;
-- THE MANAGING AGENT ON A BUILDING WITH A FIRE SAFETY SCHEDULE. Most annual
-- fire safety statements arrive from a strata or building manager rather than
-- from the owner on the title, so this column holds the working email address
-- of a real person at a real firm, and it is the address every reminder for
-- that building goes to. A refreshed copy that kept it is a copy that can send
-- a council's overdue notice to somebody's actual inbox from a test machine.
UPDATE property.fire_safety_building
   SET agent_email = CASE WHEN agent_email IS NULL OR agent_email = '' THEN agent_email
                    ELSE 'agent+' || left(md5(id::text), 10) || '@example.net' END;
-- ---------------------------------------------------------------------------
-- THE THREE REGISTERS. None of these columns is named in a way the coverage
-- check looks for (they end in _contact and _address rather than in _email or
-- _phone), and they are scrambled anyway, because what is in them is a living
-- resident's telephone number and postal address: the family who hold a right
-- of burial, the person who arranged a funeral, the tenant of a council hall.
-- The funeral director's number is a business one and goes with them, because a
-- test environment that rang a real funeral director would be worse than one
-- that rang a resident.
--
-- THE DECEASED'S OWN DETAILS ARE NOT TOUCHED. The register of interments is
-- retained as a State archive and a test refresh is not the place to start
-- rewriting it; the name in it is a deceased person's, which is not personal
-- information under the Privacy and Personal Information Protection Act, and a
-- council testing the register needs to be able to search for a real name in it.
-- ---------------------------------------------------------------------------
UPDATE property.cemetery_right
   SET holder_contact = CASE WHEN holder_contact IS NULL OR holder_contact = '' THEN holder_contact
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END,
       holder_address = CASE WHEN holder_address IS NULL OR holder_address = '' THEN holder_address
                    ELSE (abs(hashtext(id::text) % 400) + 1)::text || ' Example Street, Testville NSW 2999' END;
UPDATE property.cemetery_interment
   SET applicant_contact = CASE WHEN applicant_contact IS NULL OR applicant_contact = '' THEN applicant_contact
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END,
       funeral_director_contact = CASE WHEN funeral_director_contact IS NULL OR funeral_director_contact = '' THEN funeral_director_contact
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END,
       last_address = CASE WHEN last_address IS NULL OR last_address = '' THEN last_address
                    ELSE (abs(hashtext(id::text) % 400) + 1)::text || ' Example Street, Testville NSW 2999' END;
UPDATE property.lease_agreement
   SET lessee_contact = CASE WHEN lessee_contact IS NULL OR lessee_contact = '' THEN lessee_contact
                    ELSE 'lessee+' || left(md5(id::text), 10) || '@example.net' END;
UPDATE property.hardship_application
   SET contact_email = CASE WHEN contact_email IS NULL OR contact_email = '' THEN contact_email
                    ELSE 'hardship+' || left(md5(id::text), 10) || '@example.net' END,
       contact_phone = CASE WHEN contact_phone IS NULL OR contact_phone = '' THEN contact_phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.stp_payer
   SET contact_email = CASE WHEN contact_email IS NULL OR contact_email = '' THEN contact_email
                    ELSE 'payer+' || left(md5(id::text), 10) || '@example.net' END,
       contact_phone = CASE WHEN contact_phone IS NULL OR contact_phone = '' THEN contact_phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
-- ---------------------------------------------------------------------------
-- SERVICE REQUESTS, DEVELOPMENT, VENUES, WASTE AND THE RANGE
--
-- The officer_email columns are the council's own staff again, reached through
-- a different door. A contractor or a referral body is a small business, which
-- for a sole trader is a person's own address and their own mobile.
-- ---------------------------------------------------------------------------
UPDATE property.service_request
   SET officer_email = CASE WHEN officer_email IS NULL OR officer_email = '' THEN officer_email
                    ELSE 'officer+' || left(md5(id::text), 10) || '@example.net' END;
UPDATE property.sr_request_type
   SET actioning_officer_email = CASE WHEN actioning_officer_email IS NULL OR actioning_officer_email = '' THEN actioning_officer_email
                    ELSE 'actioning+' || left(md5(id::text), 10) || '@example.net' END,
       responsible_email       = CASE WHEN responsible_email IS NULL OR responsible_email = '' THEN responsible_email
                    ELSE 'responsible+' || left(md5(id::text), 10) || '@example.net' END;
UPDATE property.sr_workflow_step
   SET officer_email = CASE WHEN officer_email IS NULL OR officer_email = '' THEN officer_email
                    ELSE 'step+' || left(md5(id::text), 10) || '@example.net' END;
UPDATE property.sr_action_group
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'group+' || left(md5(id::text), 10) || '@example.net' END;
UPDATE property.sr_vendor
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'vendor+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.da_party
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'party+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.da_referral_body
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'referral+' || left(md5(id::text), 10) || '@example.net' END;
-- The other authorities a request can be SENT ON to, and the record of the ones
-- that were. Scrambled for exactly the reason the referral bodies above are, and
-- the principle is the one stated with the exemptions at the top of this file: a
-- column is scrambled when an exercise in test could send to it. The register's
-- phone numbers are exempt because nothing in this product dials; these two are
-- not, because "Send this request to them" emails them. A council rehearsing a
-- referral in test sees the outbound gate refuse it, which is what it should be
-- rehearsing, and a real water authority is never in the recipient field while
-- somebody is practising.
UPDATE property.external_authority
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'authority+' || left(md5(id::text), 10) || '@example.net' END;
-- The historic sends. The ROW is the council's record that it disclosed
-- something to a third party and it is kept, as it is through a resident
-- erasure; it is the recipient address that is replaced, so a restored copy
-- cannot be made to send a chase-up to the real organisation.
-- Written in the same CASE shape as every statement around it even though the
-- column is NOT NULL. The shape is the file's convention and it is what the
-- environment suite reads to decide a column is covered, so a one-off spelling
-- here would be a column that looks scrambled and is not counted as one.
UPDATE property.sr_referral_send
   SET to_email = CASE WHEN to_email IS NULL OR to_email = '' THEN to_email
                    ELSE 'authority+' || left(md5(authority_id::text), 10) || '@example.net' END;
UPDATE property.venue
   SET contact_email = CASE WHEN contact_email IS NULL OR contact_email = '' THEN contact_email
                    ELSE 'venue+' || left(md5(id::text), 10) || '@example.net' END,
       contact_phone = CASE WHEN contact_phone IS NULL OR contact_phone = '' THEN contact_phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.venue_booking
   SET contact_phone = CASE WHEN contact_phone IS NULL OR contact_phone = '' THEN contact_phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.waste_booking
   SET contact_phone = CASE WHEN contact_phone IS NULL OR contact_phone = '' THEN contact_phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.range_coach
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'coach+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
-- Ticket buyers: an order made at the box office or in the app, and a sale pulled
-- in from another ticketing platform. The order is the record of the sale and is
-- kept; the email and phone it was made with are replaced, so rehearsing a
-- refund or a resend in test can never reach the real buyer.
UPDATE property.ticket_order
   SET buyer_email = CASE WHEN buyer_email IS NULL OR buyer_email = '' THEN buyer_email
                    ELSE 'ticket+' || left(md5(id::text), 10) || '@example.net' END,
       buyer_phone = CASE WHEN buyer_phone IS NULL OR buyer_phone = '' THEN buyer_phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.ticket_external_sale
   SET buyer_email = CASE WHEN buyer_email IS NULL OR buyer_email = '' THEN buyer_email
                    ELSE 'ticket+' || left(md5(id::text), 10) || '@example.net' END;
-- A volunteer application carries the applicant's own email and phone (21c).
-- Replaced, so a test of an acceptance can never reach the real applicant.
UPDATE property.volunteer_application
   SET email = CASE WHEN email IS NULL OR email = '' THEN email
                    ELSE 'volunteer+' || left(md5(id::text), 10) || '@example.net' END,
       phone = CASE WHEN phone IS NULL OR phone = '' THEN phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
-- An animal change of owner carries the new owner's email (21d). Replaced, so a
-- test of a transfer can never reach the real person.
UPDATE property.animal_request
   SET new_owner_email = CASE WHEN new_owner_email IS NULL OR new_owner_email = '' THEN new_owner_email
                    ELSE 'animal+' || left(md5(id::text), 10) || '@example.net' END;
-- Complaints carry a contact email and phone of their own, and a sent letter
-- carries the address it went to. Replaced, so a test of a complaint
-- acknowledgement or a letter can never reach the real person.
UPDATE property.complaint
   SET contact_email = CASE WHEN contact_email IS NULL OR contact_email = '' THEN contact_email
                    ELSE 'complaint+' || left(md5(id::text), 10) || '@example.net' END,
       contact_phone = CASE WHEN contact_phone IS NULL OR contact_phone = '' THEN contact_phone
                    ELSE '0491570' || lpad(abs(hashtext(id::text) % 1000)::text, 3, '0') END;
UPDATE property.letter_sent
   SET to_address = CASE WHEN to_address IS NULL OR to_address = '' THEN to_address
                    ELSE 'letter+' || left(md5(id::text), 10) || '@example.net' END;
-- ---------------------------------------------------------------------------
-- REGISTERED DEVICES
-- ---------------------------------------------------------------------------
-- Push subscriptions and device tokens are ADDRESSES, and a restored one still
-- addresses the resident's real phone. Nothing can reach them (outbound is
-- blocked) but there is no reason at all for a scrambled copy to keep them, and
-- deleting them makes the copy safe by itself rather than safe because of a
-- setting. Residents in test simply have no devices registered, which is the
-- correct state for a system nobody has installed the app against.
DELETE FROM platform.push_subscription;
DELETE FROM platform.push_device;
-- ---------------------------------------------------------------------------
-- THE SENT COPIES OF EMAILS (migration 0276)
-- ---------------------------------------------------------------------------
-- EMPTIED, not scrambled, and this is the one block in the file where that is
-- the only defensible answer.
--
-- Everything above rewrites a contact detail and leaves the record standing,
-- because the record is what a test environment is FOR: an officer rehearsing a
-- rates run needs the rates run, not the ratepayer's telephone number. This
-- archive is different in kind. It is the full text of the council's
-- correspondence with named residents - "Dear Mrs Jean, the pothole outside 9
-- Poplar Avenue has been repaired" - held as rendered HTML in a text column,
-- with whatever was attached to it. Scrambling to_address and from_email would
-- leave every word of that behind and produce a copy that LOOKED handled, which
-- is worse than one that obviously is not.
--
-- Nothing in a test environment needs it. An officer rehearsing a send is
-- testing the send; the archive of what production sent last March is evidence,
-- and evidence belongs in production. A council handing a scrambled copy to an
-- implementation partner would otherwise be handing over its entire outgoing
-- correspondence file with it.
--
-- In this order: the messages first (property.communication.sent_message_id is
-- ON DELETE SET NULL, so the resident's timeline entries survive and simply have
-- no copy to open - exactly what they look like on a build older than 0276),
-- then the attachments they cascade to anyway, then the bodies, which nothing
-- references once the messages are gone.
DELETE FROM property.sent_message;
DELETE FROM property.sent_message_attachment;
DELETE FROM property.sent_message_part;
COMMIT;`;

/** Names, postal addresses and identity numbers. */
export const IDENTITY_MASK_SQL = String.raw`BEGIN;
-- ---------------------------------------------------------------------------
-- NAMES, POSTAL ADDRESSES AND IDENTITY NUMBERS (BR-E05)
--
-- The block above makes the copy safe to EXERCISE: nothing in it can reach a
-- real mailbox or phone. This one makes it safe to SHOW: a partner, a trainer
-- or a tester looking at the copy sees invented people, not the council's
-- residents. Each person keeps a consistent invented name, derived from their
-- own record id, so the same resident reads as the same person on every screen.
--
-- Left real on purpose: the property register (lots, streets, property
-- addresses), because rates, waste and every map depend on it and it is the
-- council's register of land, not of people; organisations' names; councillors,
-- whose names are public; and staff sign-in names and display names, so staff
-- can still sign in and recognise each other. Free text an officer typed (a
-- request description, a note) is not rewritten, because no rule can find a
-- name inside a sentence; the test environment is still protected by the
-- outbound block and its own access control.
-- ---------------------------------------------------------------------------
UPDATE property.customer
   SET first_name   = CASE WHEN kind <> 'person' THEN first_name ELSE 'Test' END,
       middle_names = CASE WHEN kind <> 'person' THEN middle_names ELSE NULL END,
       last_name    = CASE WHEN kind <> 'person' THEN last_name ELSE 'Resident ' || upper(left(md5(id::text), 6)) END,
       full_name    = CASE WHEN kind <> 'person' THEN full_name ELSE 'Test Resident ' || upper(left(md5(id::text), 6)) END,
       postal_line1 = CASE WHEN postal_line1 IS NULL OR postal_line1 = '' THEN postal_line1
                           ELSE (abs(hashtext(id::text)) % 400 + 1)::text || ' Example Street' END,
       postal_line2 = CASE WHEN postal_line2 IS NULL THEN postal_line2 ELSE NULL END,
       postal_dpid  = CASE WHEN postal_dpid IS NULL THEN postal_dpid ELSE NULL END,
       postal_barcode = CASE WHEN postal_barcode IS NULL THEN postal_barcode ELSE NULL END,
       postal_barcode_fcc = CASE WHEN postal_barcode_fcc IS NULL THEN postal_barcode_fcc ELSE NULL END;
UPDATE property.customer_contact
   SET name = CASE WHEN name IS NULL OR name = '' THEN name ELSE 'Contact ' || upper(left(md5(id::text), 6)) END;
UPDATE property.ar_debtor d
   SET name = CASE WHEN d.customer_id IS NOT NULL THEN coalesce((SELECT c.full_name FROM property.customer c WHERE c.id = d.customer_id), d.name)
                   ELSE d.name END,
       postal_line1 = CASE WHEN d.postal_line1 IS NULL OR d.postal_line1 = '' OR d.customer_id IS NULL THEN d.postal_line1
                           ELSE (abs(hashtext(d.id::text)) % 400 + 1)::text || ' Example Street' END,
       postal_line2 = CASE WHEN d.customer_id IS NULL THEN d.postal_line2 ELSE NULL END;
UPDATE property.employee
   SET first_name = CASE WHEN first_name IS NULL THEN first_name ELSE 'Staff' END,
       last_name  = CASE WHEN last_name IS NULL THEN last_name ELSE 'Member ' || upper(left(md5(id::text), 6)) END,
       preferred_name = CASE WHEN preferred_name IS NULL THEN preferred_name ELSE NULL END,
       tfn = CASE WHEN tfn IS NULL OR tfn = '' THEN tfn ELSE '000000000' END,
       bank_bsb = CASE WHEN bank_bsb IS NULL OR bank_bsb = '' THEN bank_bsb ELSE '000-000' END,
       bank_account_number = CASE WHEN bank_account_number IS NULL OR bank_account_number = '' THEN bank_account_number
                                  ELSE lpad((abs(hashtext(id::text)) % 100000000)::text, 8, '0') END,
       bank_account_name = CASE WHEN bank_account_name IS NULL OR bank_account_name = '' THEN bank_account_name
                                ELSE 'Staff Member ' || upper(left(md5(id::text), 6)) END,
       home_address_line1 = CASE WHEN home_address_line1 IS NULL OR home_address_line1 = '' THEN home_address_line1
                                 ELSE (abs(hashtext(id::text)) % 400 + 1)::text || ' Example Street' END,
       home_address_line2 = NULL;
UPDATE property.stp_lodgement
   SET message_masked = '(removed from a scrambled copy)', ato_response = NULL;
UPDATE property.applicant
   SET first_name = CASE WHEN first_name IS NULL THEN first_name ELSE 'Job' END,
       last_name  = CASE WHEN last_name IS NULL THEN last_name ELSE 'Applicant ' || upper(left(md5(id::text), 6)) END;
UPDATE property.community_contact
   SET first_name = CASE WHEN first_name IS NULL OR first_name = '' THEN first_name ELSE 'Community' END,
       surname    = CASE WHEN surname IS NULL OR surname = '' THEN surname ELSE 'Contact ' || upper(left(md5(id::text), 6)) END,
       address_line1 = CASE WHEN address_line1 IS NULL OR address_line1 = '' THEN address_line1
                            ELSE (abs(hashtext(id::text)) % 400 + 1)::text || ' Example Street' END,
       address_line2 = CASE WHEN address_line2 IS NULL THEN address_line2 ELSE NULL END;
UPDATE property.engagement_participant
   SET full_name = CASE WHEN full_name IS NULL OR full_name = '' THEN full_name ELSE 'Participant ' || upper(left(md5(id::text), 6)) END;
UPDATE property.range_coach
   SET full_name = CASE WHEN full_name IS NULL OR full_name = '' THEN full_name ELSE 'Coach ' || upper(left(md5(id::text), 6)) END;
UPDATE property.range_household_member
   SET full_name = CASE WHEN full_name IS NULL OR full_name = '' THEN full_name ELSE 'Household Member ' || upper(left(md5(id::text), 6)) END,
       date_of_birth = CASE WHEN date_of_birth IS NULL THEN date_of_birth ELSE make_date(extract(year FROM date_of_birth)::int, 1, 1) END,
       medical_notes = CASE WHEN medical_notes IS NULL OR medical_notes = '' THEN medical_notes ELSE NULL END,
       emergency_contact = CASE WHEN emergency_contact IS NULL OR emergency_contact = '' THEN emergency_contact ELSE NULL END;
UPDATE property.hardship_application
   SET applicant = CASE WHEN applicant IS NULL OR applicant = '' THEN applicant ELSE 'Hardship Applicant ' || upper(left(md5(id::text), 6)) END,
       postal_address = CASE WHEN postal_address IS NULL OR postal_address = '' THEN postal_address
                             ELSE (abs(hashtext(id::text)) % 400 + 1)::text || ' Example Street' END,
       declaration_name = CASE WHEN declaration_name IS NULL OR declaration_name = '' THEN declaration_name ELSE 'Hardship Applicant ' || upper(left(md5(id::text), 6)) END,
       pensioner_card_number = CASE WHEN pensioner_card_number IS NULL OR pensioner_card_number = '' THEN pensioner_card_number ELSE NULL END,
       centrelink_reference = CASE WHEN centrelink_reference IS NULL OR centrelink_reference = '' THEN centrelink_reference ELSE NULL END;
UPDATE property.da_party d
   SET name = CASE WHEN d.name IS NULL OR d.name = '' THEN d.name
                   WHEN d.customer_id IS NOT NULL THEN coalesce((SELECT c.full_name FROM property.customer c WHERE c.id = d.customer_id), d.name)
                   ELSE d.name END,
       licence_number = CASE WHEN licence_number IS NULL OR licence_number = '' THEN licence_number ELSE NULL END;
UPDATE property.infringement_nomination
   SET nominated_name = CASE WHEN nominated_name IS NULL OR nominated_name = '' THEN nominated_name ELSE 'Nominated Driver ' || upper(left(md5(id::text), 6)) END,
       nominated_address = CASE WHEN nominated_address IS NULL OR nominated_address = '' THEN nominated_address
                                ELSE (abs(hashtext(id::text)) % 400 + 1)::text || ' Example Street' END,
       licence_number = CASE WHEN licence_number IS NULL OR licence_number = '' THEN licence_number ELSE NULL END;
UPDATE platform.login_event
   SET full_name = CASE WHEN full_name IS NULL THEN full_name ELSE NULL END;
COMMIT;`;
