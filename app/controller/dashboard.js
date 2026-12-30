'use strict';

const { Controller } = require('egg');

class DashboardController extends Controller {
  async index() {
    this.ctx.redirect('/accounts.html');
  }

  async loginPage() {
    const query = this.ctx.querystring ? `?${this.ctx.querystring}` : '';
    this.ctx.redirect(`/login.html${query}`);
  }

  async accountsPage() {
    this.ctx.redirect('/accounts.html');
  }

  async productsPage() {
    this.ctx.redirect('/products.html');
  }

  async holdingsPage() {
    this.ctx.redirect('/holdings.html');
  }

  async monitoringPage() {
    this.ctx.redirect('/monitoring.html');
  }

  async orderRulesPage() {
    this.ctx.redirect('/order-rules.html');
  }

  async orderConfirmPage() {
    this.ctx.redirect('/order-confirm.html');
  }

  async settingsPage() {
    this.ctx.redirect('/settings.html');
  }
}

module.exports = DashboardController;
