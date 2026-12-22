"""Local substitute for Media. Receives only synthetic, on-device WebGL renders."""
from hashlib import sha256
from pathlib import Path
from uuid import uuid4


class JourneyPhoto:
    def __init__(self, delivery_id, session, existing):
        self.session = session
        self.target = dict(kind='gift_delivery', id=delivery_id)
        self.path = '/v1/gift-deliveries/' + delivery_id + '/photo'
        self.issued = '2026-12-19T02:00:00.000Z'
        self.expires = '2099-12-19T02:00:00.000Z'
        self.content = (Path(__file__).parents[2] / 'src/gifts/art/postcard.webp').read_bytes()
        self.photo = self.metadata() if existing else None
        self.number = 2 if existing else 1
        self.writes = []
        self.uploaded = None

    def metadata(self):
        return dict(id=str(uuid4()),version=2,mimeType='image/webp',byteSize=len(self.content),width=288,height=288)

    def handle(self, route, path):
        req = route.request
        if path != self.path and not path.startswith('/v1/media'):
            return False
        assert req.headers['x-xijie-expected-session'] == self.session
        if path == self.path:
            if req.method == 'PUT':
                assert self.writes == ['allocate','upload','complete']
                assert req.headers['if-match'] == '"v'+str(self.number)+'"'
                assert req.post_data_json == {'mediaId':self.next['id']}
                self.photo = self.next
                self.number += 1
                self.writes.append('bind')
            else:
                assert req.method=='GET'
            data = dict(deliveryId=self.target['id'], version=self.number, photo=self.photo, origin='journey_capture',
                        updatedAt=self.issued if self.photo else None)
        elif path.endswith('/read-url'):
            assert self.photo and path=='/v1/media/'+self.photo['id']+'/read-url'
            assert req.post_data_json['target']==self.target
            data = dict(mode='authorized_stream', url=path[:-8]+'content', expiresAt=self.expires,
                        authorizationVersion=1,readProof='synthetic.'+'a'*43)
        elif path.endswith('/content'):
            assert path=='/v1/media/'+self.photo['id']+'/content'
            route.fulfill(body=self.content,content_type='image/webp')
            return True
        elif path=='/v1/media':
            self.writes.append('allocate')
            self.input = req.post_data_json
            assert self.input['purpose']=='gift_delivery_photo' and self.input['target']==self.target
            assert self.input['mimeType']=='image/jpeg' and self.input['byteSize'] > 1000
            self.next = self.metadata()
            self.slot = str(uuid4())
            self.endpoint = '/v1/media/'+self.next['id']
            self.upload = self.endpoint+'/uploads/'+self.slot
            media = dict(id=self.next['id'],status='awaiting_upload',version=1,purpose='gift_delivery_photo',
                         authorizationVersion=1,createdAt=self.issued,updatedAt=self.issued,
                         mimeType='image/jpeg',byteSize=self.input['byteSize'])
            data = dict(media=media, upload=dict(id=self.slot,method='PUT',url=self.upload,
                        requiredHeaders={'Content-Type':'image/jpeg'},expiresAt=self.expires))
        elif path==self.upload:
            self.uploaded=req.post_data_buffer
            assert self.uploaded.startswith(bytes([255,216])) and len(self.uploaded)==self.input['byteSize']
            assert sha256(self.uploaded).hexdigest()==self.input['sha256']
            self.writes.append('upload')
            route.fulfill(status=204)
            return True
        elif path==self.endpoint+'/complete':
            assert self.uploaded
            self.writes.append('complete')
            data=dict(self.next,status='ready',purpose='gift_delivery_photo',authorizationVersion=1,
                      createdAt=self.issued,updatedAt=self.issued)
        else:
            raise AssertionError('unexpected synthetic photo request')
        route.fulfill(json={'data':data})
        return True
