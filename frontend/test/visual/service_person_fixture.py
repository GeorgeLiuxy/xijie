"""Local, synthetic service account for touch checks. No external request is needed."""


def respond_as_person(route, path, account, session, world, profile, conversation, zh):
    data, meta = [], dict(nextCursor=None)
    if path == '/v1/sessions/current':
        data = dict(id=session, accountId=account, expiresAt='2099-12-10T12:00:00Z')
    elif path == '/v1/accounts/me':
        data = dict(id=account, displayName='小禾' if zh else 'Ari', capabilities=dict(privateStoryDrafts=True))
    elif path == '/v1/accounts/me/consents':
        meta.update(directChatModelAvailable=True, storyStorage=dict(allowed=True),
                    aiTextProcessing=dict(allowed=False, authorizationVersion=1),
                    currentAuthorizationVersions=dict(ai_text_processing=1), currentDecisions={})
    elif path == '/v1/operations/resolve':
        return route.fulfill(json={'campaign': None})
    elif path == '/v1/persons':
        data = [profile]
    elif path == '/v1/worlds':
        data = [dict(id=world, code='tide', enabled=True)]
    elif path == '/v1/notifications':
        meta.update(totalCount=0, unreadCount=0)
    elif path == '/v1/conversations' and route.request.method == 'POST':
        data = dict(id=conversation, personId=profile["id"], kind='direct', canSend=True)
    else:
        return False
    route.fulfill(json={'data': data, 'meta': meta})
    return True
