"use strict";

/**
 * nodemailer's list of mail providers by name, read for a transport given a `service`. This engine always names the
 * server itself, so the list stays out and any name is unknown, as nodemailer answers one it does not list.
 */
module.exports = () => false;
