// Materials calculator (Sales → Materials calculator): requirements → materials, labour, extras → quotation.
const express = require('express');
const { requirePerm } = require('../auth');
const { ah } = require('../util');
const C = require('../services/calculator');

const r = express.Router();
const USE = requirePerm('sales'), MANAGE = requirePerm('catalog|settings');

r.get('/calc/templates', USE, ah(async (req, res) => res.json(await C.list())));
r.get('/calc/templates/:id(\\d+)', USE, ah(async (req, res) => res.json(await C.get(Number(req.params.id)))));
r.post('/calc/templates/:id(\\d+)/compute', USE, ah(async (req, res) => res.json(await C.compute(Number(req.params.id), req.body || {}))));
r.post('/calc/templates/:id(\\d+)/quote', USE, ah(async (req, res) => res.json(await C.makeQuote(req.user, Number(req.params.id), req.body || {}))));
// the product list as a menu (by category) and a line's menu ("paint 20", "category: Paint")
r.get('/calc/menu', USE, ah(async (req, res) => res.json(await C.catalogMenu())));
r.get('/calc/product-menu', USE, ah(async (req, res) => res.json(await C.productMenu(req.query.from))));
// a job: several calculations (wall + plaster + paint) and extra items → one quotation
r.post('/calc/job/compute', USE, ah(async (req, res) => res.json(await C.jobCompute(req.body || {}))));
r.post('/calc/job/quote', USE, ah(async (req, res) => res.json(await C.makeJobQuote(req.user, req.body || {}))));
r.get('/calc/industries', USE, ah(async (req, res) => res.json(await C.industries())));

r.post('/calc/templates', MANAGE, ah(async (req, res) => res.json({ id: await C.save(null, req.body || {}) })));
r.put('/calc/templates/:id(\\d+)', MANAGE, ah(async (req, res) => res.json({ id: await C.save(Number(req.params.id), req.body || {}) })));
r.delete('/calc/templates/:id(\\d+)', MANAGE, ah(async (req, res) => res.json(await C.remove(Number(req.params.id)))));
r.post('/calc/templates/:id(\\d+)/copy', MANAGE, ah(async (req, res) => res.json({ id: await C.copy(Number(req.params.id)) })));
r.post('/calc/install', MANAGE, ah(async (req, res) => res.json(await C.install(req.body.industry, req.body.keys || null))));
r.post('/calc/from-bom', MANAGE, ah(async (req, res) => res.json(await C.fromBom(Number(req.body.bom_id)))));
// the editor checks a calculator without saving it: give it requirements and lines, get the result for the default values
r.post('/calc/check', MANAGE, ah(async (req, res) => {
  const { inputs, names } = C.cleanInputs(req.body.inputs);
  C.cleanLines(req.body.lines, names);
  res.json({ ok: true, names: [...names] });
}));

module.exports = r;
