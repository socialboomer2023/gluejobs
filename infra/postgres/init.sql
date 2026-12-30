-- One database per service. Runs once, when the volume is new. `npm run dev:stack` creates those that are missing in any case.
create database gp_dev_ledger;
create database gp_dev_wallet;
create database gp_dev_player;
create database gp_dev_rng;
create database gp_dev_rules;
create database gp_dev_rgs;
create database gp_dev_cashier;
create database gp_dev_gateway;
create database gp_dev_backoffice;
