"""Provision only the Google trial. Run on the Linux host; credentials are never CLI arguments."""
import argparse
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent
PREFIX = 'elynear-google-trial'
LABEL = 'chat.reunion.environment=' + PREFIX
LOGTO_IMAGE = 'xijie/logto-auth:1.46.0-r1'
LOGTO_DB = PREFIX + '-logto-db'
IDENTITY_DB = PREFIX + '-identity-db'
LOGTO = PREFIX + '-logto'
ISSUER = 'https://auth-trial.reunion.chat'
APP = 'https://trial.reunion.chat'


def run(*args, input_bytes=None, capture=False, check=True):
    return subprocess.run(args, input=input_bytes, stdout=subprocess.PIPE if capture else None, check=check)


def check_owner(engine, kind, name):
    # Inspect only a label; full inspect output would contain environment credentials.
    location = '.Config.Labels' if kind == 'container' else '.Labels'
    listing = ['-a','--format','{{.Names}}'] if kind == 'container' else ['--format','{{.Name}}']
    result = run(engine, kind, 'ls', *listing, capture=True)
    if name not in result.stdout.decode().splitlines():
        return False
    label = run(engine, kind, 'inspect', '--format', '{{index '+location+' "chat.reunion.environment"}}', name, capture=True)
    if label.stdout.decode().strip() != PREFIX:
        raise ValueError('Existing resource is not owned by this trial: ' + name)
    return True


def write_private(path, content):
    if path.is_symlink():
        raise ValueError('Expected a private regular file')
    tmp = path.with_name(path.name + '.new-' + secrets.token_hex(6))
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w', encoding='utf8', newline='\n') as stream:
        stream.write(content)
    tmp.replace(path)


def read_private(path):
    if not path.is_file() or path.is_symlink() or (os.name == 'posix' and path.stat().st_mode & 0o077):
        raise ValueError('Expected a private regular file (0600 or 0400)')
    return path.read_text(encoding='utf-8-sig')


def db_address(engine, network):
    # Project only network names and assigned addresses. Container env includes secrets.
    inspect = '{{range $name, $net := .NetworkSettings.Networks}}{{println $name $net.IPAddress}}{{end}}'
    output = run(engine,'container','inspect','--format',inspect,LOGTO_DB,capture=True).stdout.decode().split()
    if len(output) != 2 or output[0] != network:
        raise ValueError('The trial database must have exactly its dedicated private network.')
    addr = ipaddress.IPv4Address(output[1])
    if not addr.is_private or addr.is_loopback or addr.is_multicast or addr.is_link_local or addr.is_unspecified:
        raise ValueError('Unexpected trial database address')
    return str(addr)


def env_file(state, name, values):
    for value in values.values():
        if re.search(r'[\s#="\x00]', value):
            raise ValueError('Invalid generated environment value')
    write_private(state / (name + '.env'), ''.join(key + '=' + value + '\n' for key, value in values.items()))


def prepare(state, emails):
    if not emails or any(not re.fullmatch(r'[a-zA-Z0-9._+%-]{1,64}@[a-zA-Z0-9.-]+\.[A-Za-z]{2,24}', e) for e in emails):
        raise ValueError('Supply the Google email of each invited tester')
    state.mkdir(mode=0o700, parents=True, exist_ok=True)
    if state.is_symlink() or (os.name == 'posix' and state.stat().st_mode & 0o077):
        raise ValueError('Use a trial-only 0700 directory')
    path = state / 'keys.json'
    if path.exists():
        keys = json.loads(read_private(path))
    else:
        keys = {field: secrets.token_hex(32) for field in ['logto', 'identity', 'bff', 'internal','account']}
        # Exclusive creation prevents competing initialisations from overwriting the DB credentials.
        with path.open('x', encoding='utf8') as f:
            f.write(json.dumps(keys))
    if set(keys) == {'logto','identity','bff','internal'}:
        keys['account'] = secrets.token_hex(32)
        write_private(path,json.dumps(keys))
    if set(keys) != {'logto','identity','bff','internal','account'} or any(not re.fullmatch('[a-f0-9]{64}', v) for v in keys.values()):
        raise ValueError('Invalid trial key file')
    uri = 'postgresql://trial_logto:'+keys['logto']+'@'+LOGTO_DB+':5432/google_trial_logto'
    env_file(state, 'logto-db', dict(POSTGRES_DB='google_trial_logto',POSTGRES_USER='trial_logto',POSTGRES_PASSWORD=keys['logto']))
    env_file(state, 'identity-db', dict(POSTGRES_DB='google_trial_identity',POSTGRES_USER='trial_identity',POSTGRES_PASSWORD=keys['identity']))
    env_file(state, 'logto', dict(DB_URL=uri, ENDPOINT=ISSUER, ADMIN_ENDPOINT='http://127.0.0.1:3002', TRUST_PROXY_HEADER='1'))
    env_file(state, 'identity', dict(NODE_ENV='production', IDENTITY_HOST='127.0.0.1', IDENTITY_PORT='33102',
        DATABASE_URL='postgresql://trial_identity:'+keys['identity']+'@127.0.0.1:35432/google_trial_identity',
        OIDC_ISSUER=ISSUER+'/oidc', OIDC_CALLBACK_URL=APP+'/v1/auth/callback', OIDC_CLIENT_ID=PREFIX,
        OIDC_CLIENT_SECRET=keys['bff'], OIDC_CLIENT_REGISTRATION_KEY='google-trial-android',
        OIDC_FIRST_PARTY_EXPERIENCE='false', OIDC_GOOGLE_ENABLED='true', OIDC_NATIVE_HANDOFF_ENABLED='true',
        XIJIE_GOOGLE_TRIAL_ALLOWED_EMAILS=','.join(dict.fromkeys(e.lower() for e in emails)), XIJIE_ACCOUNT_SECRET=keys['account'], DATA_RIGHTS_ENABLED='false'))


def provision(engine, state, subnet, logto_image, db_image):
    # Stdin accepts either the Google Console Web client file or a pipe carrying its JSON.
    web = json.load(sys.stdin)['web']
    secrets_data = json.loads(read_private(state/'keys.json'))
    for image_name in (logto_image, db_image):
        run(engine,'image','inspect','--format','{{.Id}}',image_name,capture=True)
    env = lambda name: str(state/(name+'.env'))
    net = PREFIX + '-net'
    if not check_owner(engine, 'network', net):
        args = ['--subnet', str(subnet)] if subnet else []
        run(engine, 'network', 'create', '--label', LABEL, *args, net)
    for name, field in [(LOGTO_DB,'logto'),(IDENTITY_DB,'identity')]:
        volume = name + '-data'
        if not check_owner(engine,'volume',volume):
            run(engine,'volume','create','--label',LABEL,volume)
        if not check_owner(engine,'container',name):
            ip_args = ['--ip',str(subnet.broadcast_address-2)] if subnet and name==LOGTO_DB else []
            run(engine,'run','--pull=never','-d','--name',name,'--label',LABEL,'--network',net,*ip_args,'--restart','unless-stopped',
                '--env-file',env(field+'-db'),'-v',volume+':/var/lib/postgresql/data',
                *(['-p','127.0.0.1:35432:5432'] if name == IDENTITY_DB else []),db_image)
        else:
            run(engine,'start',name,capture=True)
        for attempt in range(40):
            if run(engine,'exec',name,'pg_isready','-q','-U','trial_'+field,'-d','google_trial_'+field,check=False).returncode == 0:
                break
            time.sleep(1)
        else:
            raise ValueError('Trial database startup timed out')
    address = db_address(engine,net)
    hosts = ['--add-host',LOGTO_DB+':'+address]
    options = [engine,'run','--pull=never','--rm','--network',net,*hosts,'--env-file',env('logto')]
    run(*options,'--entrypoint','npm',logto_image,'run','cli','db','seed','--','--swe')
    config = json.dumps(dict(web={'client_id':web['client_id'],'client_secret':web['client_secret']},
                             bffSecret=secrets_data['bff'], internalSecret=secrets_data['internal'])).encode()
    run(*options,'-i','--entrypoint','node',logto_image,'-e',(HERE/'configure-logto.cjs').read_text(encoding='utf8'),input_bytes=config)
    running = check_owner(engine,'container',LOGTO)
    if running:
        label_key = 'chat.reunion.trial-db-address'
        prior = run(engine,'container','inspect','--format','{{index .Config.Labels "'+label_key+'"}}',LOGTO,capture=True)
        if prior.stdout.decode().strip() != address:
            # Only this stateless, verified trial container is replaced. Both DB volumes remain mounted.
            run(engine,'stop',LOGTO,capture=True)
            run(engine,'rm',LOGTO,capture=True)
            running = False
    if running:
        run(engine,'restart',LOGTO,capture=True)
    else:
        run(engine,'run','--pull=never','-d','--name',LOGTO,'--label',LABEL,'--label','chat.reunion.trial-db-address='+address,
            '--network',net,*hosts,'--restart','unless-stopped',
            '--env-file',env('logto'),'-p','127.0.0.1:33101:3001','--entrypoint','npm',logto_image,'start')
    print('Trial databases and Logto provisioned. Identity requires the dedicated TLS ingress and migrated trial build.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('prepare','provision','stop','purge'))
    parser.add_argument('--state', type=Path, default=Path('/etc/elynear-google-trial'))
    parser.add_argument('--engine', choices=('podman','docker'), default='podman')
    parser.add_argument('--email',action='append')
    parser.add_argument('--logto-image',default=LOGTO_IMAGE,help='Previously installed/redacted Logto 1.46.0 image')
    parser.add_argument('--db-image',default='postgres:17-alpine',help='Previously installed PostgreSQL 17 image for the two separate trial volumes')
    parser.add_argument('--subnet',type=ipaddress.IPv4Network,help='Optional non-overlapping private container subnet')
    parser.add_argument('--confirm-purge',choices=[PREFIX],help='Erase both isolated trial databases after stopping Identity')
    opts = parser.parse_args()
    os.umask(0o077)
    if opts.action == 'prepare':
        prepare(opts.state,opts.email)
    elif opts.action == 'provision':
        if opts.subnet and not (opts.subnet.is_private and 16 <= opts.subnet.prefixlen <= 28):
            raise ValueError('Expected a private container network')
        provision(opts.engine,opts.state,opts.subnet,opts.logto_image,opts.db_image)
    elif opts.action in ('stop','purge'):
        if opts.action == 'purge' and opts.confirm_purge != PREFIX:
            parser.error('The dedicated trial name is required to erase its two data volumes')
        for name in (LOGTO,IDENTITY_DB,LOGTO_DB):
            if check_owner(opts.engine,'container',name):
                run(opts.engine,'stop',name)
                if opts.action == 'purge':
                    run(opts.engine,'rm',name)
        if opts.action == 'purge':
            for resource, name in [('volume',IDENTITY_DB+'-data'),('volume',LOGTO_DB+'-data'),('network',PREFIX+'-net')]:
                if check_owner(opts.engine,resource,name):
                    run(opts.engine,resource,'rm',name)
            print('Isolated account, attempt, session and provider data volumes removed.')

if __name__ == '__main__':
    try:
        main()
    except (ValueError,KeyError,OSError,subprocess.CalledProcessError):
        sys.exit('Google trial provisioning did not complete. Check the failed step and isolated resources.')
