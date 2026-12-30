"""Read-only service data for the two disposable native test hosts."""
from datetime import datetime, timezone
from uuid import uuid4

from consent_fixture import ConsentFixture


def paired_sample():
    def identifier():
        return str(uuid4())

    account, session, world, person, thread = (identifier() for _ in range(5))
    now = datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
    routes = {'/v1/operations/resolve': {'campaign': None}}

    def get(path, data, **meta):
        routes['/v1/' + path] = {'data': data, 'meta': {'nextCursor': None, **meta}}

    privacy = ConsentFixture(session, initial=('privacy_notice', 'private_story_storage', 'person_voice_calls',
                                               'ai_text_processing', 'production_model_execution'))
    get('sessions/current', dict(id=session, accountId=account, expiresAt='2099-01-01T00:00:00.000Z'))
    get('accounts/me', dict(id=account, displayName='Ari', capabilities={'privateStoryDrafts': True}))
    get('accounts/me/consents', [], **privacy.meta())
    policies = privacy.policy_list('en')
    get('policies/current', policies)
    for item in policies:
        routes[item['documentUrl'].partition('?')[0]] = 'Read-only test policy for ' + item['kind']
    region = dict(id=world, code='courtyard', displayName='Sunlit Courtyard', catalogVersion=1, enabled=True)
    get('worlds', [region])
    get('worlds/' + world, region)
    kai = dict(id=person, worldId=world, displayName='Kai', relationship='Friend', version=1,
               createdAt=now, status='active', story='We walked in the courtyard.', media=[], mediaIds=[])
    get('persons', [kai])
    get('persons/' + person, kai)
    text = 'We saw the sunset.'
    message = dict(id=identifier(), conversationId=thread, sequence='1', version=1, createdAt=now,
                   author=dict(kind='persona', personId=person, displayName='Kai', aiGenerated=True),
                   kind='text', text=text)
    get('conversations', [dict(kind='direct', personId=person, conversationId=thread, title='Kai',
                               lastActivityAt=now, lastMessage=dict(message, preview=text))])
    get('conversations/' + thread, dict(id=thread, kind='direct', personId=person, canSend=True, version=1))
    get('conversations/' + thread + '/messages', [message])
    post = identifier()
    get('feed', [dict(id=post, kind='user', author={'kind': 'self'}, body='A quiet evening.', mediaIds=[],
                      reactionCount=0, commentCount=0, reactedByMe=False, reactionPreview=[], commentPreview=[],
                      createdAt=now, version=1)])
    get('wallet', dict(version=1, asOf=now, balances=[]))
    get('notifications', [], totalCount=0, unreadCount=0)
    get('play/purchases/support/history', dict(enabled=True, items=[], next=None))
    get('call-sessions/capabilities', dict(voice='ready', video='unavailable', maxSeconds=90))
    get('accounts/me/call-interests', dict(voice=None, video=None, version=1))
    for path in ['orders', 'gift-deliveries', 'gift-catalog', 'received-gifts', 'wallet/ledger',
                 'play/products', 'app-store/products', 'conversations/letters/unread', 'me/notifications',
                 'person-drafts', 'person-reminders', 'persons/' + person + '/memories',
                 'conversations/' + thread + '/call-sessions', 'posts/' + post + '/comments']:
        get(path, [])
    return routes
