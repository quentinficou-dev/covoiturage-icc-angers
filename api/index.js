const { app, ready } = require('../lib/server');
module.exports = async (req, res) => { await ready; return app(req, res); };
