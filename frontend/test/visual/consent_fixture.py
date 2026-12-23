"""Session-bound, synthetic privacy choices for the built app tests."""
from urllib.parse import parse_qs, urlsplit
from uuid import UUID, uuid4

AUTHORITIES = {
    'private_story_storage': 'storyStorage', 'private_letter_storage': 'letterStorage',
    'person_letter_replies': 'letterReplies', 'production_model_execution': 'productionModelExecution',
    'ai_text_processing': 'aiTextProcessing', 'private_chat_photo_storage': 'chatPhotoStorage',
    'person_chat_image_replies': 'chatImageReplies', 'private_chat_reply_speech': 'chatReplySpeech',
    'private_person_voice_storage': 'personVoiceStorage', 'virtual_gift_storage': 'giftStorage',
    'gift_delivery_photo_storage': 'giftPhotoStorage', 'person_gift_returns': 'giftReturns',
    'person_gather_replies': 'gatherReplies', 'person_voice_calls': 'voiceCalls',
    'person_world_actions': 'worldActionProcessing', 'person_story_branches': 'storyBranches',
    'person_offline_life': 'offlineLife', 'private_photo_storage': 'photoStorage',
    'private_person_photo_storage': 'personPhotoStorage',
}


class ConsentFixture:
    def __init__(self, session, initial=('privacy_notice', 'private_story_storage')):
        self.session = session
        self.ids = {purpose: str(uuid4()) for purpose in ['privacy_notice', *AUTHORITIES]}
        self.versions = {purpose: int(purpose in initial) for purpose in self.ids}
        self.decisions = {p: 'acknowledge' if p == 'privacy_notice' else 'grant' for p in initial}
        self.calls, self.receipts, self.grants, self.direct_only = [], {}, [], False
        self.flags = dict(requiresProductionModelConsent=True, directChatModelAvailable=True,
                          letterReplyModelAvailable=True, photoReplyModelAvailable=True)

    def meta(self):
        result = dict(**self.flags, currentDecisions=self.decisions.copy(), currentAuthorizationVersions=self.versions.copy())
        for purpose, name in AUTHORITIES.items():
            result[name] = dict(allowed=self.decisions.get(purpose) == 'grant',
                                authorizationVersion=self.versions[purpose])
        result['storyStorage']['privateFeedAllowed'] = result['storyStorage']['allowed']
        result['directTextProcessing'] = result['aiTextProcessing'].copy()
        if self.direct_only:
            result['aiTextProcessing']['allowed'] = False
        return result

    def policy_list(self, locale):
        assert locale in ('en', 'zh-CN')
        return [dict(id=uid, kind=key, version=1, documentUrl=f'/v1/policies/{uid}/1?locale={locale}')
                for key, uid in self.ids.items()]

    def post(self, body, key):
        UUID(key)
        if key in self.receipts:
            previous, receipt = self.receipts[key]
            assert previous == body
            return receipt
        purpose = body['purpose']
        assert body['policyId'] == self.ids[purpose] and body['version'] == 1
        assert body['decision'] == ('acknowledge' if purpose == 'privacy_notice' else 'grant')
        assert self.versions[purpose] == body['expectedAuthorizationVersion']
        assert 'body' not in body and 'text' not in body
        if purpose == 'ai_text_processing':
            self.direct_only = body.get('grantScope') == 'direct_chat'
        self.decisions[purpose] = body['decision']
        self.versions[purpose] += 1
        receipt = dict(**body, id=str(uuid4()), authorizationVersion=self.versions[purpose])
        self.grants.append(purpose)
        self.receipts[key] = body, receipt
        return receipt

    def handle(self, route):
        request = route.request
        url = urlsplit(request.url)
        path = url.path
        if not path.startswith('/v1/policies/') and path != '/v1/accounts/me/consents':
            return False
        self.calls.append((path, request.method))
        if path == '/v1/accounts/me/consents':
            assert request.headers['x-xijie-expected-session'] == self.session
            if request.method == 'GET':
                route.fulfill(json=dict(data=[], meta=self.meta()))
            else:
                assert request.method == 'POST'
                receipt = self.post(request.post_data_json, request.headers['idempotency-key'])
                route.fulfill(json=dict(data=receipt))
        elif path == '/v1/policies/current':
            route.fulfill(json=dict(data=self.policy_list(parse_qs(url.query)['locale'][0])))
        else:
            purpose = next(key for key, uid in self.ids.items() if path == f'/v1/policies/{uid}/1')
            route.fulfill(body='Fixture terms for ' + purpose, content_type='text/plain')
        return True
