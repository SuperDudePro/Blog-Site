// Protected configuration. Empty values are intentional activation interlocks.
// No API keys, KV credentials, contact records or recipient lists belong here.
export const sites = {
  OOD: {
    repository: '',
    baseline: '7cb6dc54d804740eb90011972c56ae63740a358a',
    floor: '',
    activation: '',
    enabled: false,
    origin: '',
    route: '',
    folder: '',
    file: '',
    history: [],
    historyReviewed: false,
    fields: {
      origin: 'profile.origin', slug: 'manifest.slug',
      title: 'manifest.title', excerpt: 'manifest.excerpt',
      image: 'manifest.image', canonical: 'manifest.canonical'
    },
    segmentSha256: '',
    testSegmentSha256: '',
    keySha256: '',
    fromSha256: '',
    kvOriginSha256: ''
  },
  LE: {
    repository: '',
    baseline: 'c1341ce84167aa7e27923f5fd19f109f78421128',
    floor: '',
    activation: '',
    enabled: false,
    origin: '',
    route: '',
    folder: '',
    file: '',
    history: [],
    historyReviewed: false,
    fields: {
      origin: 'profile.origin', slug: 'manifest.slug',
      title: 'manifest.title', excerpt: 'manifest.excerpt',
      image: 'manifest.image', canonical: 'manifest.canonical'
    },
    segmentSha256: '',
    testSegmentSha256: '',
    keySha256: '',
    fromSha256: '',
    kvOriginSha256: ''
  }
};
