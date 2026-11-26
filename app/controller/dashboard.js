'use strict';

const { Controller } = require('egg');

class DashboardController extends Controller {
  async index() {
    this.ctx.redirect('/accounts.html');
  }

  async loginPage() {
    this.ctx.redirect('/login.html');
  }

  async accountsPage() {
    this.ctx.redirect('/accounts.html');
  }

  async productsPage() {
    this.ctx.redirect('/products.html');
  }

  async monitoringPage() {
    this.ctx.redirect('/monitoring.html');
  }

  async settingsPage() {
    this.ctx.redirect('/settings.html');
  }
}

module.exports = DashboardController;
