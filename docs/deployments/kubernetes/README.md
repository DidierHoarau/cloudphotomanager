# Deploying with Kubernetes.

In the [cloudphotomanager] directory, you will find an example of deployment using Yaml files (with Kustomize)

To Launch the application in Kubenetes:

```bash
git clone https://github.com/DidierHoarau/cloudphotomanager
cd cloudphotomanager/docs/deployments/kubernetes/cloudphotomanager
kubectl kustomize . | kubectl apply -f -
```

The bundled manifest sizes the container for image classification: a 1 Gi
memory limit with a 448 MiB main heap cap (`NODE_MAX_OLD_SPACE_SIZE`) and a
256 MiB classification worker heap. See the
[resource sizing](../README.md#resource-sizing) section for the rationale and
the override knobs.
