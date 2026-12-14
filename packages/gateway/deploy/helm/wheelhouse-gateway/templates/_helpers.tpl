{{- define "wheelhouse-gateway.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "wheelhouse-gateway.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{- define "wheelhouse-gateway.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" }}
app.kubernetes.io/name: {{ include "wheelhouse-gateway.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{- define "wheelhouse-gateway.selectorLabels" -}}
app.kubernetes.io/name: {{ include "wheelhouse-gateway.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/component: gateway
{{- end }}

{{- define "wheelhouse-gateway.postgresqlSelectorLabels" -}}
app.kubernetes.io/name: {{ include "wheelhouse-gateway.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/component: postgresql
{{- end }}

{{- define "wheelhouse-gateway.postgresqlName" -}}
{{- printf "%s-postgresql" (include "wheelhouse-gateway.fullname" .) | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "wheelhouse-gateway.serviceAccountName" -}}
{{- if .Values.serviceAccount.create }}
{{- default (include "wheelhouse-gateway.fullname" .) .Values.serviceAccount.name }}
{{- else }}
{{- default "default" .Values.serviceAccount.name }}
{{- end }}
{{- end }}

{{/* repository@digest when a digest is set, otherwise repository:tag. */}}
{{- define "wheelhouse-gateway.imageRef" -}}
{{- if .image.digest }}
{{- printf "%s@%s" .image.repository .image.digest }}
{{- else }}
{{- printf "%s:%s" .image.repository (toString (default .appVersion .image.tag)) }}
{{- end }}
{{- end }}

{{- define "wheelhouse-gateway.image" -}}
{{- include "wheelhouse-gateway.imageRef" (dict "image" .Values.image "appVersion" .Chart.AppVersion) }}
{{- end }}

{{- define "wheelhouse-gateway.postgresqlImage" -}}
{{- include "wheelhouse-gateway.imageRef" (dict "image" .Values.postgresql.image "appVersion" "17") }}
{{- end }}

{{- define "wheelhouse-gateway.envSecret" -}}
{{- required "gateway.existingSecret is required: a Secret made from your gateway.env (docs/deploy.md, \"Install with Helm\")" .Values.gateway.existingSecret }}
{{- end }}

{{- define "wheelhouse-gateway.postgresqlSecret" -}}
{{- required "postgresql.auth.existingSecret is required with the bundled PostgreSQL (docs/deploy.md, \"Install with Helm\")" .Values.postgresql.auth.existingSecret }}
{{- end }}
