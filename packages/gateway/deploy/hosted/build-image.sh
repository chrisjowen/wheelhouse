#!/bin/bash
# Builds the golden image (an AMI) that hosted machines boot from (docs/hosted.md).
#
# Everything goes through the provisioner role, so everything it makes is tagged wh-managed=true:
# a throwaway key pair and security group (SSH from this computer's IP only), one t3.small build
# VM from the current Ubuntu 24.04 amd64 image, then the AMI. The VM, key pair and group are
# deleted again however the script ends. It prints the AMI id for WHC_HOSTED_IMAGE.
#
#   WHC_WHEELHOUSE_VERSION  Wheelhouse npm version (defaults to the gateway release pin)
#   WHC_WHEELHOUSE_PACKAGE and WHC_WHEELHOUSE_REGISTRY select the npm package and HTTPS registry
#   WHC_FIRSTMATE_REPOSITORY and WHC_FIRSTMATE_REF select the Firstmate repository and tag/branch
#   WHC_IMAGE_SUBNET        optional public build subnet with internet access
#   WHC_IMAGE_BASE_AMI      optional Ubuntu 24.04 amd64 AMI
#   WHC_HOSTED_IDENTITY_CERT_FILE  regional AWS RSA certificate (required outside us-east-1)
#   WHEELHOUSE_PACKAGE     a Wheelhouse package file (`npm pack` of a checkout) to install instead
#   WHC_IMAGE_CLAUDE_CODE  1 (default) installs Claude Code in the image, 0 leaves it out
#   AWS_REGION             default us-east-1
set -euo pipefail
cd "$(dirname "$0")/../.."
export AWS_REGION="${AWS_REGION:-us-east-1}" AWS_PAGER=""
if [ "$AWS_REGION" != us-east-1 ] && [ -z "${WHC_HOSTED_IDENTITY_CERT_FILE:-}" ]; then
	echo "Set WHC_HOSTED_IDENTITY_CERT_FILE to the AWS RSA certificate for $AWS_REGION" >&2
	exit 1
fi
STAMP="$(date -u +%Y%m%d-%H%M%S)"
NAME="wh-hosted-${STAMP}"
TAGS="{Key=wh-managed,Value=true},{Key=Name,Value=${NAME}},{Key=purpose,Value=wheelhouse-hosted-image}"
WORK="$(mktemp -d)"
KEY="$WORK/key.pem"
INSTANCE="" GROUP="" KEYPAIR=""
aws() { command aws --output text "$@"; }
log() { echo "== $(date -u +%T) $*" >&2; }

cleanup() {
	set +e
	if [ -n "$INSTANCE" ]; then
		log "terminating build VM $INSTANCE"
		aws ec2 terminate-instances --instance-ids "$INSTANCE" >/dev/null
		aws ec2 wait instance-terminated --instance-ids "$INSTANCE"
	fi
	[ -n "$GROUP" ] && aws ec2 delete-security-group --group-id "$GROUP" && log "deleted security group $GROUP"
	[ -n "$KEYPAIR" ] && aws ec2 delete-key-pair --key-name "$KEYPAIR" >/dev/null && log "deleted key pair $KEYPAIR"
	rm -rf "$WORK"
}
trap cleanup EXIT

log "building the connector"
connector="$WORK/connector"
mkdir -p "$connector"
npm run build -- --outDir "$connector/dist" >/dev/null
rm -rf "$connector/dist/private"
cp package.json package-lock.json "$connector/"
node "$connector/dist/hosted/upgrade.js" --fingerprint --root "$connector" >"$connector/.gateway-artifact.sha256"
tar -czf "$WORK/whc-connector.tgz" -C "$connector" .gateway-artifact.sha256 dist package.json package-lock.json
default_version=$(node --input-type=module -e 'const {WHEELHOUSE_PIN} = await import(process.argv[1]); console.log(WHEELHOUSE_PIN.version);' "$connector/dist/hosted/release.js")
wheelhouse_version="${WHC_WHEELHOUSE_VERSION:-${WHEELHOUSE_VERSION:-$default_version}}"
wheelhouse_package="${WHC_WHEELHOUSE_PACKAGE:-@chrisjowen/wheelhouse}"
wheelhouse_registry="${WHC_WHEELHOUSE_REGISTRY:-https://registry.npmjs.org}"
firstmate_repo="${WHC_FIRSTMATE_REPOSITORY:-https://github.com/kunchenguid/firstmate}"
firstmate_ref="${WHC_FIRSTMATE_REF:-main}"

MYIP="$(curl -fsS https://checkip.amazonaws.com)"
if [ -n "${WHC_IMAGE_SUBNET:-}" ]; then
	VPC="$(aws ec2 describe-subnets --subnet-ids "$WHC_IMAGE_SUBNET" --query 'Subnets[0].VpcId')"
else
	VPC="$(aws ec2 describe-vpcs --filters Name=is-default,Values=true --query 'Vpcs[0].VpcId')"
fi
[ -n "$VPC" ] && [ "$VPC" != None ] || { log "set WHC_IMAGE_SUBNET to an internet-reachable build subnet"; exit 1; }
BASE="${WHC_IMAGE_BASE_AMI:-$(aws ssm get-parameter --name /aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id --query Parameter.Value)}"
log "base image $BASE, VPC $VPC, SSH from $MYIP"

KEYPAIR="$NAME"
aws ec2 create-key-pair --key-name "$KEYPAIR" --key-type ed25519 --tag-specifications "ResourceType=key-pair,Tags=[$TAGS]" \
	--query KeyMaterial >"$KEY"
chmod 600 "$KEY"
GROUP="$(aws ec2 create-security-group --group-name "$NAME" --description "Wheelhouse image build, SSH from one IP" --vpc-id "$VPC" \
	--tag-specifications "ResourceType=security-group,Tags=[$TAGS]" --query GroupId)"
aws ec2 authorize-security-group-ingress --group-id "$GROUP" --protocol tcp --port 22 --cidr "$MYIP/32" >/dev/null

NETWORK=(--security-group-ids "$GROUP")
if [ -n "${WHC_IMAGE_SUBNET:-}" ]; then
	NETWORK=(--network-interfaces "DeviceIndex=0,SubnetId=$WHC_IMAGE_SUBNET,Groups=$GROUP,AssociatePublicIpAddress=true")
fi
INSTANCE="$(aws ec2 run-instances --image-id "$BASE" --instance-type t3.small --key-name "$KEYPAIR" "${NETWORK[@]}" \
	--block-device-mappings 'DeviceName=/dev/sda1,Ebs={VolumeSize=12,VolumeType=gp3,DeleteOnTermination=true}' \
	--metadata-options HttpTokens=required,HttpEndpoint=enabled \
	--tag-specifications "ResourceType=instance,Tags=[$TAGS]" "ResourceType=volume,Tags=[$TAGS]" \
	--query 'Instances[0].InstanceId')"
log "build VM $INSTANCE"
aws ec2 wait instance-running --instance-ids "$INSTANCE"
IP="$(aws ec2 describe-instances --instance-ids "$INSTANCE" --query 'Reservations[0].Instances[0].PublicIpAddress')"
SSH=(-i "$KEY" -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile="$WORK/known_hosts" -o ConnectTimeout=5 -o BatchMode=yes)
for _ in $(seq 1 60); do ssh "${SSH[@]}" "ubuntu@$IP" true 2>/dev/null && break; sleep 3; done
ssh "${SSH[@]}" "ubuntu@$IP" 'cloud-init status --wait >/dev/null'

log "installing"
scp "${SSH[@]}" -q "$WORK/whc-connector.tgz" deploy/hosted/install.sh deploy/hosted/wheelhouse.service deploy/hosted/whc-connector.service "ubuntu@$IP:/tmp/"
[ -z "${WHEELHOUSE_PACKAGE:-}" ] || scp "${SSH[@]}" -q "$WHEELHOUSE_PACKAGE" "ubuntu@$IP:/tmp/wheelhouse.tgz"
[ -z "${WHC_HOSTED_IDENTITY_CERT_FILE:-}" ] || scp "${SSH[@]}" -q "$WHC_HOSTED_IDENTITY_CERT_FILE" "ubuntu@$IP:/tmp/aws-identity.pem"
install_args=$(printf ' %q' "$wheelhouse_version" "$wheelhouse_package" "$wheelhouse_registry" "$firstmate_repo" "$firstmate_ref" "${WHC_IMAGE_CLAUDE_CODE:-1}")
# shellcheck disable=SC2029 # The arguments are quoted on the client for the remote shell.
ssh "${SSH[@]}" "ubuntu@$IP" "sudo bash /tmp/install.sh$install_args" | tee "$WORK/install.log" >&2
grep -q '^WHC_IMAGE_READY$' "$WORK/install.log" || { log "install did not finish"; exit 1; }

log "stopping the build VM and taking the image"
aws ec2 stop-instances --instance-ids "$INSTANCE" >/dev/null
aws ec2 wait instance-stopped --instance-ids "$INSTANCE"
IMAGE="$(aws ec2 create-image --instance-id "$INSTANCE" --name "$NAME" --description "Wheelhouse Cloud hosted machine image ${STAMP}" \
	--tag-specifications "ResourceType=image,Tags=[$TAGS]" "ResourceType=snapshot,Tags=[$TAGS]" --query ImageId)"
aws ec2 wait image-available --image-ids "$IMAGE"
log "image $IMAGE is available"
echo "$IMAGE"
