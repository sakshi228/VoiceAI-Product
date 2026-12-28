import django.db.models.deletion
from django.db import migrations, models


def agents_from_personas(apps, schema_editor):
    """Every script uploaded so far becomes an agent in the library."""
    Agent = apps.get_model('simulator', 'Agent')
    CampaignPersona = apps.get_model('simulator', 'CampaignPersona')
    for persona in CampaignPersona.objects.exclude(content='').order_by('uploaded_at'):
        stem = persona.file_name.rsplit('.', 1)[0].strip()
        agent = Agent.objects.create(
            name=(persona.campaign_name or stem or f'Agent {persona.campaign_id}')[:200],
            file_name=persona.file_name,
            content=persona.content,
        )
        # .update(): keep the real upload dates (auto_now / auto_now_add would write today's)
        Agent.objects.filter(pk=agent.pk).update(created_at=persona.uploaded_at, updated_at=persona.uploaded_at)
        CampaignPersona.objects.filter(pk=persona.pk).update(agent=agent)


class Migration(migrations.Migration):

    dependencies = [
        ('simulator', '0002_campaignpersona'),
    ]

    operations = [
        migrations.CreateModel(
            name='Agent',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('name', models.CharField(max_length=200)),
                ('file_name', models.CharField(blank=True, max_length=255)),
                ('content', models.TextField()),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('updated_at', models.DateTimeField(auto_now=True)),
            ],
            options={
                'ordering': ['-updated_at', '-id'],
            },
        ),
        migrations.AddField(
            model_name='campaignpersona',
            name='agent',
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='personas', to='simulator.agent'),
        ),
        migrations.RunPython(agents_from_personas, migrations.RunPython.noop),
    ]
