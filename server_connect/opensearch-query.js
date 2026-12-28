require('dotenv').config();
const { Client } = require('@opensearch-project/opensearch');

const opsUser = process.env.OPS_USERNAME;
const opsPass = process.env.OPS_PASSWORD;
const opsUrl = process.env.OPS_URL;
// default index.max_result_window, the most one search can return
const PAGE_SIZE = 10000;

exports.ops_query = async function (options) {
  const timestampField = this.parse(options.timestampField) || '@timestamp';
  const sortField = this.parse(options.sort_field);
  const sortOrder = this.parse(options.sort_order) || 'desc';
  // Optional key/value and function filters (each is ANDed in when provided)
  const pKey = this.parse(options.p_key);
  const pValue = this.parse(options.p_value);
  const functionFilter = this.parse(options.entry_type);
  const opensearchConfig = {
    node: opsUrl,
    auth: {
      username: opsUser,
      password: opsPass,
    },
    ssl: {
      rejectUnauthorized: options.ssl_check ? true : false,
    },
    headers: {
      'Content-Type': 'application/json',
    },
  };

  const opensearchClient = new Client(opensearchConfig);
  const indexName = this.parse(options.index);

  const body = {
    query: {
      bool: {
        must: [
          // Remove the match part if options.field or options.query is missing
          options.field && options.query
            ? {
                match_phrase: {
                  [this.parse(options.field)]: this.parse(options.query),
                },
              }
            : undefined,
          options.fromTimestamp && options.toTimestamp
            ? {
                range: {
                  [timestampField]: {
                    gte: this.parse(options.fromTimestamp),
                    lte: this.parse(options.toTimestamp),
                  },
                },
              }
            : undefined,
            options.is_note ?
            {
              term: {
                is_note: this.parse(options.is_note),
              },
            }
            : undefined,
          // Optional filter on the p_key field, ex: p_key = TRANSACTION
          pKey
            ? {
                match_phrase: {
                  p_key: pKey,
                },
              }
            : undefined,
          // Optional filter on the p_value field, ex: p_value = 34569345
          pValue
            ? {
                match_phrase: {
                  p_value: pValue,
                },
              }
            : undefined,
          // Optional filter on the entry_type field, ex: entry_type = NOTE or entry_type = [NOTE, TRACE]
          functionFilter
            ? Array.isArray(functionFilter)
              ? {
                terms: {
                  entry_type: functionFilter,
                },
              }
              : {
                match_phrase: {
                  entry_type: functionFilter,
                },
              }
            : undefined,
        ].filter(Boolean),
      },
    },
    sort: sortField
      ? [{ [sortField]: sortOrder }]
      : undefined,
  };
  
  if (options.output_fields) {
    body._source = this.parse(options.output_fields).split(',');
  }
  try {
    // Without an index the search runs over every index in the cluster
    if (!indexName) throw new Error('index is required');

    let response = await opensearchClient.search({
      index: indexName, size: PAGE_SIZE, track_total_hits: true, body,
    });
    let hits = response.body.hits.hits;

    // A scroll holds a context on every shard and the cluster limits how many can be
    // open, so only use one when the result does not fit in a single page
    if (response.body.hits.total.value > hits.length) {
      response = await opensearchClient.search({
        index: indexName, size: PAGE_SIZE, scroll: '1m', body,
      });
      hits = response.body.hits.hits;
      try {
        let page = hits;
        while (page.length) {
          response = await opensearchClient.scroll({
            body: { scroll: '1m', scroll_id: response.body._scroll_id },
          });
          page = response.body.hits.hits;
          hits = hits.concat(page);
        }
      } finally {
        await opensearchClient
          .clearScroll({ body: { scroll_id: response.body._scroll_id } })
          .catch(console.error);
      }
    }

    return hits.map(hit => hit._source);
  } catch (error) {
    console.error(error);
    throw new Error(error);
  }
}